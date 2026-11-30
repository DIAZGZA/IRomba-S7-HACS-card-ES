// Development builds are published automatically from this branch.
const CARD_VERSION = "0.2.0";

const FEATURES = { PAUSE: 4, STOP: 8, RETURN_HOME: 16, LOCATE: 512, CLEAN_SPOT: 1024, START: 8192 };
const STATE_META = {
  docked: ["En la base", "mdi:home-map-marker", "green"],
  charging: ["Cargando", "mdi:battery-charging", "green"],
  cleaning: ["Limpiando", "mdi:robot-vacuum", "blue"],
  paused: ["En pausa", "mdi:pause-circle", "amber"],
  returning: ["Volviendo a la base", "mdi:home-import-outline", "blue"],
  error: ["Requiere ayuda", "mdi:alert-circle", "red"],
  idle: ["Listo", "mdi:robot-vacuum", "neutral"],
  unavailable: ["No disponible", "mdi:cloud-off-outline", "neutral"],
  unknown: ["Estado desconocido", "mdi:help-circle-outline", "neutral"]
};
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"}[c]));

class IRoombaS7Card extends HTMLElement {
  constructor() { super(); this.attachShadow({mode:"open"}); this._related={}; this._loaded=""; this._busy=""; this._lastCommands={}; }
  static getStubConfig(hass) { return {entity:Object.keys(hass?.states||{}).find(id=>id.startsWith("vacuum."))||"",show_stats:true}; }
  static getConfigElement() { return document.createElement("iroomba-s7-card-editor"); }
  setConfig(config) { if(!config?.entity) throw new Error("Selecciona una entidad de aspiradora"); this._config={show_stats:true,...config}; this._loaded=""; this.render(); this._discover(); }
  set hass(hass) { this._hass=hass; this.render(); this._discover(); }
  getCardSize() { return this._config?.show_stats===false?5:7; }
  _vacuum() { return this._hass?.states?.[this._config?.entity]; }
  _state(id) { return id?this._hass?.states?.[id]:undefined; }
  _on(id) { return ["on","true","charging","yes","1"].includes(String(this._state(id)?.state||"").toLowerCase()); }
  _supports(bit) { return (Number(this._vacuum()?.attributes?.supported_features||0)&bit)===bit; }
  _normal(v) { if(!v||["unavailable","unknown"].includes(v.state)) return v?.state||"unavailable"; if(v.state==="docked"&&this._on(this._related.charging))return "charging"; return STATE_META[v.state]?v.state:"unknown"; }
  async _discover() {
    const id=this._config?.entity; if(!this._hass||!id||this._loaded===id)return; this._loaded=id;
    try {
      const registry=await this._hass.callWS({type:"config/entity_registry/list"});
      const vacuum=registry.find(e=>e.entity_id===id); if(!vacuum?.device_id)return;
      const entries=registry.filter(e=>e.device_id===vacuum.device_id&&!e.disabled_by);
      const find=(...patterns)=>entries.find(e=>{const h=[e.entity_id,e.original_name,e.name,e.translation_key,e.unique_id].filter(Boolean).join(" ").toLowerCase();return patterns.some(p=>h.includes(p));})?.entity_id;
      this._related={
        battery:find("battery"), charging:find("charging"), binFull:find("bin_full","bin full"),
        average:find("average_mission_time","average mission time"), total:find("total_missions","total missions"),
        success:find("successful_missions","successful missions"), failed:find("failed_missions","failed missions"),
        canceled:find("canceled_missions","cancelled_missions","canceled missions","cancelled missions"),
        cleaningTime:find("total_cleaning_time","total cleaning time")
      }; this.render();
    } catch(error) { console.warn("iRoomba S7 Card: entity discovery failed",error); }
  }
  _call(service) {
    if(!this._hass)return;
    const now=Date.now();
    if(now-(this._lastCommands[service]||0)<600)return;
    this._lastCommands[service]=now;
    this._busy=service;
    this.render();
    let cleared=false;
    const clear=()=>{if(cleared)return;cleared=true;if(this._busy===service){this._busy="";this.render();}};
    const timeout=setTimeout(clear,1500);
    Promise.resolve(this._hass.callService("vacuum",service,{entity_id:this._config.entity}))
      .catch(error=>console.error(`iRoomba S7 Card: vacuum.${service} failed`,error))
      .finally(()=>{clearTimeout(timeout);clear();});
  }
  _moreInfo(entityId) { if(entityId)this.dispatchEvent(new CustomEvent("hass-more-info",{detail:{entityId},bubbles:true,composed:true})); }
  _button(service,icon,label,show,primary=false) {
    if(!show)return ""; const busy=this._busy===service;
    return `<button class="${primary?"primary":""}" data-service="${service}"><ha-icon class="${busy?"spin":""}" icon="${busy?"mdi:loading":icon}"></ha-icon><span>${esc(label)}</span></button>`;
  }
  _stat(id,label) { const s=this._state(id); if(!s||["unknown","unavailable"].includes(s.state))return ""; const unit=s.attributes?.unit_of_measurement||""; return `<div class="stat" data-info="${esc(id)}"><span>${esc(label)}</span><b>${esc(s.state)}${unit?" "+esc(unit):""}</b></div>`; }
  _maintenanceKey(){return `iroomba-s7-card:${this._config.entity}:maintenance`;}
  _maintenanceState(){try{return JSON.parse(localStorage.getItem(this._maintenanceKey())||"{}")||{};}catch{return {};}}
  _metric(unit){
    if(unit==="days")return Date.now()/86400000;
    if(unit==="runs")return Number(this._state(this._related.total)?.state);
    const s=this._state(this._related.cleaningTime),value=Number(s?.state),u=String(s?.attributes?.unit_of_measurement||"").toLowerCase();
    return Number.isFinite(value)?value*(u==="h"||u.includes("hour")?60:1):NaN;
  }
  _resetMaintenance(part){
    const data=this._maintenanceState(),unit=this._config[`${part}_unit`]||"runs",metric=this._metric(unit);
    data[part]={at:Date.now(),baseline:Number.isFinite(metric)?metric:0};
    try{localStorage.setItem(this._maintenanceKey(),JSON.stringify(data));}catch(error){console.warn("iRoomba S7 Card: maintenance reset could not be saved",error);}
    this.render();
  }
  _maintenance(part,label,icon){
    const interval=Number(this._config[`${part}_interval`]||0); if(!(interval>0))return "";
    const unit=this._config[`${part}_unit`]||"runs",saved=this._maintenanceState()[part],now=this._metric(unit);
    if(!saved||!Number.isFinite(now)){const text=saved?`${label}: faltan estadísticas para el dispositivo seleccionado`:`${label}: haz clic para reiniciar tras el próximo cambio`;return `<button class="serviceIcon muted" data-reset="${part}" title="${esc(text)}" aria-label="${esc(text)}"><ha-icon icon="${icon}"></ha-icon></button>`;}
    const used=Math.max(0,now-Number(saved.baseline||0)),remaining=Math.ceil(interval-used),ratio=Math.min(1,used/interval),overdue=remaining<=0,warn=!overdue&&ratio>=.8;
    const units=unit==="days"?"días":unit==="minutes"?"min.":"ciclos";
    const text=overdue?`${label}: cambiar ahora · ${Math.abs(remaining)} ${units} excedidos`:`${label}: quedan ${remaining} ${units}`;
    return `<button class="serviceIcon ${overdue?"overdue":warn?"warn":""}" data-reset="${part}" title="${esc(text)} · haz clic para reiniciar" aria-label="${esc(text)}. Haz clic para reiniciar"><ha-icon icon="${icon}"></ha-icon></button>`;
  }
  render() {
    if(!this._config)return; const v=this._vacuum();
    if(!v){this.shadowRoot.innerHTML=`<ha-card><div class="missing">No se encontró la entidad <code>${esc(this._config.entity)}</code>.</div></ha-card>`;return;}
    const state=this._normal(v), meta=STATE_META[state]||STATE_META.unknown, title=this._config.title||v.attributes?.friendly_name||"Roomba";
    const rawBattery=this._state(this._related.battery)?.state??v.attributes?.battery_level, battery=Number(rawBattery);
    const binFull=this._on(this._related.binFull)||v.attributes?.bin_full===true, binPresent=v.attributes?.bin_present!==false;
    const active=["cleaning","returning"].includes(state);
    const controls=[
      this._button("start","mdi:play",state==="paused"?"Reanudar":"Iniciar",this._supports(FEATURES.START),true),
      this._button("pause","mdi:pause","Pausar",this._supports(FEATURES.PAUSE)),
      this._button("stop","mdi:stop","Detener",this._supports(FEATURES.STOP)),
      this._button("return_to_base","mdi:home-import-outline","A la base",this._supports(FEATURES.RETURN_HOME)),
      this._button("locate","mdi:map-marker-sound","Localizar",this._supports(FEATURES.LOCATE)),
      this._button("clean_spot","mdi:target","Zona",this._supports(FEATURES.CLEAN_SPOT))
    ].join("");
    const stats=[this._stat(this._related.average,"Limpieza media"),this._stat(this._related.success,"Completadas"),this._stat(this._related.failed,"Fallidas"),this._stat(this._related.canceled,"Canceladas"),this._stat(this._related.total,"Ciclos totales")].join("");
    const binText=!binPresent?"El depósito no está colocado":binFull?"El depósito está lleno y debe vaciarse":"El depósito está colocado y no está lleno";
    const binStatus=`<span class="serviceIcon binIcon ${!binPresent?"warn":binFull?"overdue":""}" title="${esc(binText)}" aria-label="${esc(binText)}" role="img"><ha-icon icon="${!binPresent?"mdi:delete-off":binFull?"mdi:delete-alert":"mdi:delete-outline"}"></ha-icon></span>`;
    const maintenance=[binStatus,this._maintenance("filter","Filtro","mdi:air-filter"),this._maintenance("brush","Cepillos","mdi:brush-variant")].join("");
    this.shadowRoot.innerHTML=`<style>
      :host{display:block;--accent:var(--primary-color,#03a9f4)}*{box-sizing:border-box}ha-card{overflow:hidden;color:var(--primary-text-color);--state:var(--secondary-text-color,#888)}ha-card[data-tone=green]{--state:var(--success-color,#43a047)}ha-card[data-tone=blue]{--state:var(--info-color,var(--accent))}ha-card[data-tone=amber]{--state:var(--warning-color,#ff9800)}ha-card[data-tone=red]{--state:var(--error-color,#db4437)}

