/*! 长安启源 · 车辆卡片 v0.4.0
 * 随「长安启源」Home Assistant 集成一起发布：JS 与背景图由集成自动提供并注册，
 * 不需要再手动放到 config/www 或在「资源」里添加。
 * 必选：车锁（单按钮切换）/ 空调（固定显示）
 * 可选：其余功能，编辑器里勾选即显示
 */
const CARD_VERSION = "0.4.0";
const TAG = "changan-qiyuan-card";
const FRONTEND_BASE = "/changan_qiyuan/frontend";
const DEFAULT_BACKGROUND = FRONTEND_BASE + "/a07-bg.png";

const OPTIONAL_FEATURES = [
  { id: "location", label: "车辆位置（点一下打开地图）" },
  { id: "battery", label: "剩余电量 / 续航" },
  { id: "cabin", label: "车内温度 / 湿度" },
  { id: "odo", label: "总里程" },
  { id: "trunk", label: "后备箱" },
  { id: "window", label: "车窗留缝" },
  { id: "quick_cool", label: "速冷" },
  { id: "quick_heat", label: "速热" },
  { id: "seat_driver", label: "主驾座椅加热" },
  { id: "seat_passenger", label: "副驾座椅加热" },
  { id: "sentry", label: "哨兵模式" },
  { id: "tyres", label: "四轮胎压" },
  { id: "updated", label: "车况更新时间" },
];
const DEFAULT_FEATURES = OPTIONAL_FEATURES.map((f) => f.id);
const FAN_LABELS = { 1: "1 档", 2: "2 档", 3: "3 档", 4: "4 档", 5: "5 档" };
const PENDING_TTL = 25000;
const UNAVAILABLE = ["unavailable", "unknown", "none", ""];

class ChanganQiyuanCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._config = {};
    this._prefix = "";
    this._hass = null;
    this._pending = {};
    this._ticker = null;
  }

  static getConfigElement() {
    return document.createElement("changan-qiyuan-card-editor");
  }

  static getStubConfig(hass) {
    let prefix = "";
    const climate = Object.keys((hass && hass.states) || {}).find(
      (e) => e.startsWith("climate.") && e.includes("qi_yuan"),
    );
    if (climate) prefix = climate.split(".")[1].replace(/_kong_diao$/, "");
    return {
      type: "custom:changan-qiyuan-card",
      prefix,
      title: "我的爱车",
      subtitle: "长安启源 A07",
      background: DEFAULT_BACKGROUND,
      features: DEFAULT_FEATURES,
    };
  }

  setConfig(config) {
    if (!config || typeof config !== "object") throw new Error("配置必须是对象");
    const prefix = config.prefix || ChanganQiyuanCard.getStubConfig(this._hass || { states: {} }).prefix;
    if (!prefix) throw new Error("请填写 prefix（实体前缀，例如 qi_yuan_a07_abc123）");
    const features = Array.isArray(config.features)
      ? config.features.filter((f) => OPTIONAL_FEATURES.some((o) => o.id === f))
      : DEFAULT_FEATURES;
    this._config = { ...config, features };
    this._prefix = prefix;
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    this._render();
  }

  getCardSize() {
    return 12;
  }

  /* ---------------- 实体 ---------------- */
  _id(domain, suffix) {
    return `${domain}.${this._prefix}_${suffix}`;
  }

  _st(eid) {
    return (this._hass && this._hass.states[eid]) || null;
  }

  _ok(eid) {
    const s = this._st(eid);
    return !!s && !UNAVAILABLE.includes(s.state);
  }

  _val(eid, def = null) {
    const s = this._st(eid);
    if (!s || UNAVAILABLE.includes(s.state)) return def;
    const n = parseFloat(s.state);
    return Number.isNaN(n) ? s.state : n;
  }

  _on(eid) {
    const s = this._st(eid);
    if (!s) return false;
    return s.state === "on" || s.state === "open" || s.state === "opening";
  }

  _attr(eid, name, def = null) {
    const s = this._st(eid);
    return s && s.attributes && s.attributes[name] !== undefined ? s.attributes[name] : def;
  }

  _has(f) {
    return this._config.features.includes(f);
  }

  /* ---------------- 待确认状态（防连点/防视觉回弹） ---------------- */
  _setPending(eid, target) {
    this._pending[eid] = { target, ts: Date.now() };
    this._render();
    this._ensureTicker();
  }

  _pendingOf(eid) {
    const p = this._pending[eid];
    if (!p) return null;
    if (Date.now() - p.ts > PENDING_TTL) {
      delete this._pending[eid];
      return null;
    }
    return p;
  }

  _effectiveOn(eid) {
    const p = this._pendingOf(eid);
    if (p) return p.target === "on";
    return this._on(eid);
  }

  _isPending(eid) {
    return !!this._pendingOf(eid);
  }

  _ensureTicker() {
    if (this._ticker) return;
    this._ticker = setInterval(() => {
      let alive = false;
      const now = Date.now();
      Object.keys(this._pending).forEach((k) => {
        if (now - this._pending[k].ts > PENDING_TTL) delete this._pending[k];
        else alive = true;
      });
      this._render();
      if (!alive) {
        clearInterval(this._ticker);
        this._ticker = null;
      }
    }, 2000);
  }

  disconnectedCallback() {
    if (this._ticker) clearInterval(this._ticker);
    this._ticker = null;
  }

  /* ---------------- 下发 ---------------- */
  _call(domain, service, data) {
    if (!this._hass) return;
    this._hass.callService(domain, service, data || {});
  }

  _switchTo(suffix, on) {
    const eid = this._id("switch", suffix);
    if (!this._ok(eid) || this._isPending(eid)) return;
    this._setPending(eid, on ? "on" : "off");
    this._call("switch", on ? "turn_on" : "turn_off", { entity_id: eid });
  }

  _lockTo(lock) {
    const eid = this._id("lock", "che_men_suo");
    if (!this._ok(eid)) return;
    this._setPending(eid, lock ? "locked" : "unlocked");
    this._call("lock", lock ? "lock" : "unlock", { entity_id: eid });
  }

  _coverTo(open) {
    const eid = this._id("cover", "hou_bei_xiang");
    if (!this._ok(eid)) return;
    this._setPending(eid, open ? "open" : "closed");
    this._call("cover", open ? "open_cover" : "close_cover", { entity_id: eid });
  }

  _selectTo(suffix, option) {
    const eid = this._id("select", suffix);
    if (!this._ok(eid) || this._isPending(eid)) return;
    this._setPending(eid, option);
    this._call("select", "select_option", { entity_id: eid, option });
  }

  _acPower(on) {
    const eid = this._id("climate", "kong_diao");
    if (!this._ok(eid) || this._isPending(eid)) return;
    this._setPending(eid, on ? "on" : "off");
    this._call("climate", "set_hvac_mode", { entity_id: eid, hvac_mode: on ? "heat_cool" : "off" });
  }

  _setTemp(delta) {
    const eid = this._id("climate", "kong_diao");
    const s = this._st(eid);
    if (!s) return;
    const cur = Math.round(s.attributes.temperature ?? 24);
    const lo = Math.round(s.attributes.min_temp ?? 18);
    const hi = Math.round(s.attributes.max_temp ?? 32);
    const next = Math.max(lo, Math.min(hi, cur + delta));
    if (next === cur) return;
    this._setPending(eid, "on");
    this._call("climate", "set_temperature", { entity_id: eid, temperature: next });
  }

  _setFan(level) {
    const eid = this._id("climate", "kong_diao");
    if (!this._ok(eid)) return;
    this._setPending(eid, "on");
    this._call("climate", "set_fan_mode", { entity_id: eid, fan_mode: String(level) });
  }

  /* ---------------- 状态推导 ---------------- */
  _acInfo() {
    const eid = this._id("climate", "kong_diao");
    const s = this._st(eid);
    const pending = this._pendingOf(eid);
    const wind = s ? Math.round(parseFloat(s.attributes.fan_mode) || 0) : 0;
    let on = !!s && s.state !== "off";
    if (pending) on = pending.target === "on";
    const temp = Math.round((s && s.attributes.temperature) || 24);
    return { eid, on, wind, temp, pending: !!pending };
  }

  /* ---------------- 渲染 ---------------- */
  _render() {
    if (!this._hass || !this._prefix) return;

    const lockEid = this._id("lock", "che_men_suo");
    const lockPending = this._pendingOf(lockEid);
    const locked = lockPending ? lockPending.target === "locked" : (this._st(lockEid) || {}).state === "locked";
    const soc = this._val(this._id("sensor", "sheng_yu_dian_liang"));
    const rng = this._val(this._id("sensor", "sheng_yu_xu_hang"));
    const odo = this._val(this._id("sensor", "zong_li_cheng"));
    const cabinT = this._val(this._id("sensor", "che_nei_wen_du"));
    const cabinH = this._val(this._id("sensor", "che_nei_shi_du"));
    const ac = this._acInfo();
    const sentryEid = this._id("switch", "shao_bing_mo_shi");
    const sentryOn = this._effectiveOn(sentryEid);
    const sentryPending = this._isPending(sentryEid);
    const trunkEid = this._id("cover", "hou_bei_xiang");
    const trunkOpen = this._pendingOf(trunkEid) ? this._pendingOf(trunkEid).target === "open" : this._on(trunkEid);
    const bg = this._config.background || "";

    const stat = (label, value, unit) =>
      `<div class="stat"><span class="sk">${label}</span><span class="sv">${value}${unit ? `<span class="su">${unit}</span>` : ""}</span></div>`;

    const stats = [];
    if (this._has("battery")) {
      stats.push(stat("电量", soc === null ? "—" : Math.round(soc), "%"));
      stats.push(stat("续航", rng === null ? "—" : Math.round(rng), "km"));
    }
    if (this._has("odo")) stats.push(stat("里程", odo === null ? "—" : Math.round(odo), "km"));
    if (this._has("cabin")) {
      stats.push(stat("车内", cabinT === null ? "—" : cabinT.toFixed(1), "℃"));
      stats.push(stat("湿度", cabinH === null ? "—" : Math.round(cabinH), "%"));
    }

    const badges = [];
    badges.push(`<span class="badge ${locked ? "ok" : "warn"}">${locked ? "已上锁" : "已解锁"}</span>`);
    if (ac.on) badges.push(`<span class="badge ok">空调 ${ac.temp}℃</span>`);
    if (sentryOn) badges.push(`<span class="badge ok">哨兵中</span>`);
    if (trunkOpen) badges.push(`<span class="badge warn">后备箱已开</span>`);

    const parts = [];

    /* 顶部：图片 + 标题 + 状态 + 数据行 */
    parts.push(`
      <div class="hero" style="${bg ? `background-image:url('${bg}')` : ""}">
        <div class="hero-fade"></div>
        <div class="hero-top">
          <div>
            <div class="title">${this._config.title || "我的爱车"}</div>
            <div class="subtitle">${this._config.subtitle || "长安启源 A07"}</div>
          </div>
          <div class="badges">${badges.join("")}</div>
        </div>
      </div>
      ${stats.length ? `<div class="stats">${stats.join("")}</div>` : ""}`);

    /* 第一行：车锁（单按钮）+ 后备箱 + 车窗留缝 */
    const rowTiles = [`<button class="tile lock ${locked ? "locked" : "unlocked"} ${lockPending ? "pending" : ""}" data-act="lock-toggle">
            <ha-icon icon="${locked ? "mdi:lock" : "mdi:lock-open-variant"}"></ha-icon>
            <span class="t-name">${lockPending ? "下发中…" : locked ? "已上锁" : "已解锁"}</span>
            <span class="t-state">${lockPending ? "请稍候" : locked ? "点击解锁" : "点击上锁"}</span>
          </button>`];
    if (this._has("trunk")) {
      rowTiles.push(`<button class="tile ${trunkOpen ? "active" : ""}" data-act="trunk">
            <ha-icon icon="mdi:car-side"></ha-icon><span class="t-name">后备箱</span>
            <span class="t-state">${this._isPending(trunkEid) ? "下发中…" : trunkOpen ? "已开启" : "已关闭"}</span>
          </button>`);
    }
    if (this._has("window")) {
      const wEid = this._id("switch", "che_chuang_liu_feng");
      const wOn = this._effectiveOn(wEid);
      rowTiles.push(`<button class="tile ${wOn ? "active" : ""}" data-act="window">
            <ha-icon icon="mdi:car-windshield"></ha-icon><span class="t-name">车窗留缝</span>
            <span class="t-state">${this._isPending(wEid) ? "下发中…" : wOn ? "已留缝" : "已关闭"}</span>
          </button>`);
    }
    parts.push(`<div class="section"><div class="tiles" style="grid-template-columns:repeat(${rowTiles.length},1fr)">${rowTiles.join("")}</div></div>`);

    /* 车辆位置（可选） */
    if (this._has("location")) {
      const locEid = this._id("sensor", "che_liang_wei_zhi");
      const ls = this._st(locEid) || {};
      const la = ls.attributes || {};
      const addr = ls.state && ls.state !== "unknown" && ls.state !== "unavailable" ? ls.state : "暂无定位";
      const gps = String(la["GPS时间"] || "").slice(11, 16);
      parts.push(`
        <div class="section">
          <div class="loc" data-act="loc" title="点击打开地图">
            <ha-icon icon="mdi:map-marker-radius"></ha-icon>
            <span class="loc-addr">${addr}</span>
            ${gps ? `<span class="loc-time">${gps}</span>` : ""}
            <ha-icon class="loc-go" icon="mdi:chevron-right"></ha-icon>
          </div>
        </div>`);
    }

    /* 必选 2：空调 */
    const fanSegs = [1, 2, 3, 4, 5]
      .map((n) => `<button class="seg ${ac.wind === n && ac.on ? "on" : ""}" data-act="fan" data-val="${n}">${n}</button>`)
      .join("");
    const quickCoolOn = ac.on && ac.temp <= 18;
    const quickHeatOn = ac.on && ac.temp >= 32;
    const quickBtns = [];
    if (this._has("quick_cool")) {
      quickBtns.push(`<button class="qbtn cool ${quickCoolOn ? "on" : ""} ${ac.pending ? "pending" : ""}" data-act="quick-cool"><ha-icon icon="mdi:snowflake"></ha-icon>速冷</button>`);
    }
    if (this._has("quick_heat")) {
      quickBtns.push(`<button class="qbtn heat ${quickHeatOn ? "on" : ""} ${ac.pending ? "pending" : ""}" data-act="quick-heat"><ha-icon icon="mdi:weather-sunny"></ha-icon>速热</button>`);
    }
    parts.push(`
      <div class="section">
        <div class="ac ${ac.pending ? "pending" : ""}">
          <div class="ac-head">
            <button class="power ${ac.on ? "on" : ""}" data-act="ac-power">
              <ha-icon icon="mdi:power"></ha-icon>${ac.on ? "关闭" : "开启"}
            </button>
            <div class="tempbox">
              <button class="round" data-act="temp" data-val="-1">−</button>
              <div class="temp"><span class="tv">${ac.temp}</span><span class="tu">℃</span></div>
              <button class="round" data-act="temp" data-val="1">+</button>
            </div>
            ${quickBtns.length ? `<div class="quicks">${quickBtns.join("")}</div>` : ""}
          </div>
          <div class="fan">
            <span class="fan-label">风量</span>
            <div class="segs">${fanSegs}</div>
            <span class="fan-val">${ac.wind > 0 && ac.on ? FAN_LABELS[ac.wind] || ac.wind + " 档" : "关"}</span>
          </div>
        </div>
      </div>`);


    /* 可选：座椅 */
    if (this._has("seat_driver") || this._has("seat_passenger")) {
      const seats = [];
      if (this._has("seat_driver")) seats.push(this._seat("主驾", "zhu_jia_zuo_yi_jia_re"));
      if (this._has("seat_passenger")) seats.push(this._seat("副驾", "fu_jia_zuo_yi_jia_re"));
      parts.push(`<div class="section"><div class="seats">${seats.join("")}</div></div>`);
    }

    /* 可选：哨兵 */
    if (this._has("sentry")) {
      const selEid = this._id("select", "shao_bing_ling_min_du");
      const level = (this._pendingOf(selEid) || {}).target || (this._st(selEid) || {}).state || "中";
      const lv = ["低", "中", "高"]
        .map((l) => `<button class="seg ${level === l ? "on" : ""}" data-act="sentry-level" data-val="${l}">${l}</button>`)
        .join("");
      parts.push(`
        <div class="section">
          <div class="sentry">
            <div class="s-line">
              <span class="s-state">${sentryOn ? "站岗中" : "未开启"} · 灵敏度 ${level}${sentryPending ? " · 下发中…" : ""}</span>
              <button class="qbtn s-btn ${sentryOn ? "on" : ""} ${sentryPending ? "pending" : ""}" data-act="sentry">${sentryOn ? "关闭" : "开启"}</button>
            </div>
            <div class="segs wide">${lv}</div>
          </div>
        </div>`);
    }

    /* 可选：胎压 / 更新时间 */
    const info = [];
    if (this._has("tyres")) {
      const p = (n) => this._val(this._id("sensor", n));
      const tyre = (label, v) =>
        `<div class="tyre ${v !== null && v < 200 ? "low" : ""}"><span class="tn">${label}</span><span class="tv">${v === null ? "—" : Math.round(v)}</span><span class="tu">kPa</span></div>`;
      info.push(`<div class="tyres">
        ${tyre("左前", p("zuo_qian_tai_ya"))}${tyre("右前", p("you_qian_tai_ya"))}
        ${tyre("左后", p("zuo_hou_tai_ya"))}${tyre("右后", p("you_hou_tai_ya"))}</div>`);
    }
    if (this._has("updated")) {
      info.push(`<div class="meta dim">车况更新 ${this._timeText(this._st(this._id("sensor", "che_kuang_geng_xin_shi_jian")))}</div>`);
    }
    if (info.length) parts.push(`<div class="section">${info.join("")}</div>`);

    this.shadowRoot.innerHTML = `
      <style>${this._css()}</style>
      <ha-card>${parts.join("")}</ha-card>`;

    this.shadowRoot.querySelectorAll("[data-act]").forEach((el) => {
      el.addEventListener("click", (ev) => this._onAct(ev.currentTarget));
    });
  }

  _seat(label, suffix) {
    const eid = this._id("select", suffix);
    const s = this._st(eid);
    const pending = this._pendingOf(eid);
    const cur = pending ? pending.target : (s && !UNAVAILABLE.includes(s.state) ? s.state : "—");
    const opts = (s && s.attributes.options) || ["关", "1档", "2档", "3档"];
    const btns = opts
      .map((o) => `<button class="seg ${cur === o ? "on" : ""}" data-act="seat" data-entity="${suffix}" data-val="${o}">${o}</button>`)
      .join("");
    return `<div class="seat"><div class="seat-head"><span>${label}</span><span class="seat-cur">${pending ? "下发中…" : cur}</span></div>
      <div class="segs">${btns}</div></div>`;
  }

  _timeText(stateObj) {
    if (!stateObj || UNAVAILABLE.includes(stateObj.state)) return "未知";
    const d = new Date(stateObj.state);
    if (Number.isNaN(d.getTime())) return stateObj.state;
    const diff = Math.round((Date.now() - d.getTime()) / 60000);
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    const rel = diff < 1 ? "刚刚" : diff < 60 ? `${diff} 分钟前` : `${Math.round(diff / 60)} 小时前`;
    return `${hh}:${mm}（${rel}）`;
  }

  _onAct(el) {
    const act = el.dataset.act;
    const val = el.dataset.val;
    const ac = this._acInfo();
    switch (act) {
      case "loc": {
        const eid = this._id("sensor", "che_liang_wei_zhi");
        const a = (this._st(eid) || {}).attributes || {};
        const lat = a["纬度"], lng = a["经度"];
        if (lat == null || lng == null) {
          this._toast("还没有定位数据");
          break;
        }
        const url = `https://uri.amap.com/marker?position=${lng},${lat}&name=${encodeURIComponent("我的车")}&coordinate=gaode&callnative=1`;
        window.open(url, "_blank");
        break;
      }
      case "lock-toggle": {
        const eid = this._id("lock", "che_men_suo");
        const p = this._pendingOf(eid);
        const isLocked = p ? p.target === "locked" : ((this._st(eid) || {}).state === "locked");
        this._lockTo(!isLocked);
        break;
      }
      case "unlock": this._lockTo(false); break;
      case "lock": this._lockTo(true); break;
      case "trunk": this._coverTo(!this._on(this._id("cover", "hou_bei_xiang"))); break;
      case "window": this._switchTo("che_chuang_liu_feng", !this._effectiveOn(this._id("switch", "che_chuang_liu_feng"))); break;
      case "temp": this._setTemp(parseInt(val, 10)); break;
      case "fan": this._setFan(parseInt(val, 10)); break;
      case "ac-power": this._acPower(!ac.on); break;
      case "quick-cool":
        if (ac.on && ac.temp <= 18) this._switchTo("su_leng", false);
        else this._switchTo("su_leng", true);
        break;
      case "quick-heat":
        if (ac.on && ac.temp >= 32) this._switchTo("su_re", false);
        else this._switchTo("su_re", true);
        break;
      case "seat": this._selectTo(el.dataset.entity, val); break;
      case "sentry": this._switchTo("shao_bing_mo_shi", !this._effectiveOn(this._id("switch", "shao_bing_mo_shi"))); break;
      case "sentry-level": this._selectTo("shao_bing_ling_min_du", val); break;
      default: break;
    }
  }

  _css() {
    return `
      :host { display: block; }
      ha-card {
        position: relative; overflow: hidden; border-radius: 24px; padding: 0;
        background: linear-gradient(180deg, #0e141b 0%, #0a0f14 100%);
        color: #eaf2f8; border: 1px solid rgba(255,255,255,.07);
        box-shadow: 0 18px 44px rgba(0,0,0,.42);
      }
      /* ---------- 顶部图片 ---------- */
      .hero {
        position: relative; height: 188px; background-color: #0d1319;
        background-size: cover; background-position: center 42%; background-repeat: no-repeat;
      }
      .hero-fade {
        position: absolute; inset: 0;
        background: linear-gradient(180deg, rgba(8,12,17,.55) 0%, rgba(8,12,17,.12) 38%, rgba(10,15,20,.82) 86%, #0e141b 100%);
      }
      .hero-top { position: absolute; inset: 0; padding: 16px 18px; display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; }
      .title { font-size: 24px; font-weight: 700; letter-spacing: .4px; text-shadow: 0 2px 10px rgba(0,0,0,.5); }
      .subtitle { font-size: 12px; opacity: .74; margin-top: 2px; }
      .badges { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; }
      .badge { font-size: 11px; padding: 4px 10px; border-radius: 999px; backdrop-filter: blur(6px);
        background: rgba(255,255,255,.12); border: 1px solid rgba(255,255,255,.16); }
      .badge.ok { background: rgba(95,212,168,.18); border-color: rgba(95,212,168,.42); color: #c4ffe8; }
      .badge.warn { background: rgba(255,183,94,.18); border-color: rgba(255,183,94,.44); color: #ffdcae; }
      /* ---------- 数据行 ---------- */
      .stats { display: flex; flex-wrap: wrap; align-items: baseline; gap: 3px 18px; padding: 9px 16px 1px; }
      .stat { display: inline-flex; align-items: baseline; gap: 5px; }
      .sk { font-size: 11px; opacity: .48; }
      .sv { font-size: 14px; font-weight: 600; letter-spacing: .2px; }
      .su { font-size: 9.5px; opacity: .55; margin-left: 1px; }
      /* ---------- 区块 ---------- */
      .section { padding: 12px 16px 0; }
      .tiles { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; }
      .tiles.two { grid-template-columns: repeat(2, 1fr); }
      .tile { border: 1px solid rgba(255,255,255,.09); background: rgba(255,255,255,.05); color: inherit;
        border-radius: 16px; padding: 13px 8px 11px; display: flex; flex-direction: column; align-items: center; gap: 5px;
        cursor: pointer; transition: .18s; font-family: inherit; }
      .tile:hover { background: rgba(255,255,255,.12); }
      .tile.active { background: rgba(95,212,168,.16); border-color: rgba(95,212,168,.4); }
      .tile.pending { opacity: .72; }
      .tile.lock.locked { background: rgba(95,212,168,.17); border-color: rgba(95,212,168,.44); }
      .tile.lock.unlocked { background: rgba(255,183,94,.17); border-color: rgba(255,183,94,.44); }
      .tile.lock.locked ha-icon { color: #9ff0cf; }
      .tile.lock.unlocked ha-icon { color: #ffd9a8; }
      .tile ha-icon { --mdc-icon-size: 25px; }
      .t-name { font-size: 13px; }
      .t-state { font-size: 11px; opacity: .6; }
      /* ---------- 空调 ---------- */
      .ac { border: 1px solid rgba(255,255,255,.09); border-radius: 20px; padding: 13px; background: rgba(255,255,255,.045); }
      .ac.pending { border-color: rgba(95,212,168,.35); }
      .ac-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      .power { display: inline-flex; align-items: center; gap: 5px; border-radius: 999px; padding: 9px 15px;
        font-size: 13px; font-family: inherit; cursor: pointer; color: inherit;
        border: 1px solid rgba(255,255,255,.14); background: rgba(255,255,255,.06); }
      .power ha-icon { --mdc-icon-size: 17px; }
      .power.on { background: rgba(95,212,168,.2); border-color: rgba(95,212,168,.45); color: #c9ffe9; }
      .tempbox { display: flex; align-items: center; gap: 8px; margin-left: auto; }
      .round { width: 36px; height: 36px; border-radius: 50%; border: 1px solid rgba(255,255,255,.15);
        background: rgba(255,255,255,.07); color: inherit; font-size: 19px; cursor: pointer; line-height: 1; }
      .round:hover { background: rgba(255,255,255,.15); }
      .temp { min-width: 72px; text-align: center; }
      .tv { font-size: 34px; font-weight: 700; line-height: 1; }
      .tu { font-size: 14px; opacity: .68; margin-left: 1px; }
      .quicks { display: flex; gap: 7px; width: 100%; margin-top: 10px; }
      .qbtn { flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 5px;
        border-radius: 999px; padding: 8px 12px; font-size: 12.5px; font-family: inherit; cursor: pointer;
        border: 1px solid rgba(255,255,255,.12); background: rgba(255,255,255,.05); color: rgba(234,242,248,.62); transition: .18s; }
      .qbtn ha-icon { --mdc-icon-size: 16px; }
      .qbtn:hover { background: rgba(255,255,255,.12); }
      .qbtn.cool.on { background: rgba(96,180,255,.22); border-color: rgba(120,200,255,.55); color: #d6f0ff; }
      .qbtn.heat.on { background: rgba(255,166,86,.22); border-color: rgba(255,180,110,.55); color: #ffe6c9; }
      .qbtn.pending { opacity: .75; }
      .fan { display: flex; align-items: center; gap: 10px; margin-top: 11px; }
      .fan-label, .fan-val { font-size: 12px; opacity: .62; white-space: nowrap; }
      .segs { display: flex; gap: 6px; flex: 1; }
      .segs.wide { margin-top: 9px; }
      .seg { flex: 1; padding: 8px 0; border-radius: 10px; font-size: 12.5px; cursor: pointer; font-family: inherit;
        border: 1px solid rgba(255,255,255,.11); background: rgba(255,255,255,.04); color: inherit; }
      .seg:hover { background: rgba(255,255,255,.12); }
      .seg.on { background: rgba(95,212,168,.2); border-color: rgba(95,212,168,.48); color: #d8ffef; font-weight: 600; }
      /* ---------- 座椅 / 哨兵 ---------- */
      .seats { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
      .seat { border: 1px solid rgba(255,255,255,.09); border-radius: 16px; padding: 10px 12px; background: rgba(255,255,255,.045); }
      .seat-head { display: flex; justify-content: space-between; font-size: 12.5px; margin-bottom: 8px; }
      .seat-cur { opacity: .65; }
      .sentry { border: 1px solid rgba(255,255,255,.09); border-radius: 16px; padding: 12px; background: rgba(255,255,255,.045); }
      .s-line { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
      .s-line .qbtn { flex: 0 0 auto; }
      .s-state { font-size: 13.5px; opacity: .82; }
      .qbtn.s-btn { padding: 11px 22px; font-size: 14px; }
      .qbtn.s-btn ha-icon { --mdc-icon-size: 19px; }
      .sentry .seg { padding: 10px 0; font-size: 13px; }
      .loc { display: flex; align-items: center; gap: 8px; padding: 10px 14px; border-radius: 14px;
        background: rgba(255,255,255,.05); border: 1px solid rgba(255,255,255,.08);
        cursor: pointer; transition: background .16s ease; }
      .loc:hover { background: rgba(255,255,255,.1); }
      .loc ha-icon { color: #8fc9ff; --mdc-icon-size: 18px; flex: none; }
      .loc-addr { flex: 1; font-size: 12.5px; opacity: .9; white-space: nowrap; overflow: hidden;
        text-overflow: ellipsis; }
      .loc-time { font-size: 11px; opacity: .5; flex: none; }
      .loc .loc-go { color: rgba(255,255,255,.4); --mdc-icon-size: 16px; }
      /* ---------- 胎压 ---------- */
      .tyres { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
      .tyre { display: flex; align-items: baseline; gap: 3px; padding: 7px 8px; border-radius: 10px;
        background: rgba(255,255,255,.045); border: 1px solid rgba(255,255,255,.07); }
      .tyre.low { border-color: rgba(255,120,120,.5); background: rgba(255,120,120,.12); }
      .tn { font-size: 10px; opacity: .55; }
      .tv { font-size: 13.5px; font-weight: 600; }
      .tu { font-size: 9px; opacity: .45; }
      .meta { font-size: 11.5px; opacity: .5; margin-bottom: 14px; }
      .meta.dim { margin-top: 10px; }
    `;
  }
}

/* ---------------- 可视化编辑器 ---------------- */
class ChanganQiyuanCardEditor extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._config = {};
    this._built = false;
  }

  setConfig(config) {
    this._config = { ...(config || {}) };
    if (!this._built) this._build();
    this._sync();
  }

  set hass(hass) {
    this._hass = hass;
  }

  _build() {
    this._built = true;
    const rows = [
      ["title", "标题", "我的爱车"],
      ["subtitle", "副标题", "长安启源 A07"],
      ["prefix", "实体前缀（必填）", "qi_yuan_a07_abc123"],
      ["background", "背景图片 URL", DEFAULT_BACKGROUND],
    ];
    const fields = rows
      .map(
        ([key, label, ph]) => `
        <label class="row">
          <span class="lbl">${label}</span>
          <input class="txt" data-key="${key}" placeholder="${ph}" />
        </label>`,
      )
      .join("");
    const boxes = OPTIONAL_FEATURES.map(
      (f) => `
      <label class="cb">
        <input type="checkbox" data-feat="${f.id}" />
        <span>${f.label}</span>
      </label>`,
    ).join("");
    this.shadowRoot.innerHTML = `
      <style>
        :host { display: block; padding: 4px 2px 12px; color: var(--primary-text-color); }
        .row { display: flex; align-items: center; gap: 10px; margin: 8px 0; }
        .lbl { flex: 0 0 130px; font-size: 13px; opacity: .8; }
        .txt { flex: 1; box-sizing: border-box; padding: 8px 10px; font-size: 13px;
          border-radius: 8px; border: 1px solid var(--divider-color, #ccc);
          background: var(--card-background-color, #fff); color: inherit; }
        .sec { margin: 16px 0 6px; font-size: 13px; font-weight: 600; }
        .hint { font-size: 12px; opacity: .6; line-height: 1.7; margin: 4px 0 10px; }
        .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 2px 10px; }
        .cb { display: flex; align-items: center; gap: 7px; font-size: 13px;
          padding: 5px 2px; cursor: pointer; }
        .cb input { width: 16px; height: 16px; }
      </style>
      <div class="hint">固定显示（不可关闭）：<b>解锁 / 闭锁 · 空调</b>。下面勾选的为可选功能。</div>
      ${fields}
      <div class="sec">可选功能</div>
      <div class="grid">${boxes}</div>`;

    this.shadowRoot.querySelectorAll(".txt").forEach((el) =>
      el.addEventListener("input", () => this._changed()),
    );
    this.shadowRoot.querySelectorAll("[data-feat]").forEach((el) =>
      el.addEventListener("change", () => this._changed()),
    );
  }

  _sync() {
    const d = {
      title: this._config.title ?? "我的爱车",
      subtitle: this._config.subtitle ?? "长安启源 A07",
      prefix: this._config.prefix ?? "",
      background: this._config.background ?? DEFAULT_BACKGROUND,
    };
    this.shadowRoot.querySelectorAll(".txt").forEach((el) => {
      if (this.shadowRoot.activeElement === el) return;
      el.value = d[el.dataset.key] ?? "";
    });
    const feats = Array.isArray(this._config.features)
      ? this._config.features
      : DEFAULT_FEATURES;
    this.shadowRoot.querySelectorAll("[data-feat]").forEach((el) => {
      el.checked = feats.includes(el.dataset.feat);
    });
  }

  _changed() {
    const cfg = { ...this._config };
    this.shadowRoot.querySelectorAll(".txt").forEach((el) => {
      const v = el.value.trim();
      if (v) cfg[el.dataset.key] = v;
      else delete cfg[el.dataset.key];
    });
    cfg.features = Array.from(this.shadowRoot.querySelectorAll("[data-feat]"))
      .filter((el) => el.checked)
      .map((el) => el.dataset.feat);
    this._config = cfg;
    this.dispatchEvent(new CustomEvent("config-changed", { detail: { config: cfg } }));
  }
}

// 旧版卡片资源若还在页面里（例如 YAML 模式的 resources:），先加载的先注册会盖住新版，
// 所以只在未定义时注册，避免 "already defined" 抛错把整段脚本打断。
if (!customElements.get(TAG)) customElements.define(TAG, ChanganQiyuanCard);
if (!customElements.get("changan-qiyuan-card-editor")) {
  customElements.define("changan-qiyuan-card-editor", ChanganQiyuanCardEditor);
}

window.customCards = window.customCards || [];
if (!window.customCards.some((c) => c.type === "changan-qiyuan-card")) {
  window.customCards.push({
    type: "changan-qiyuan-card",
    name: "长安启源 · 车辆卡片",
    description: "启源 A07 车控卡片：解锁/闭锁/空调固定，其余功能勾选添加。",
    preview: true,
  });
}
ChanganQiyuanCard.prototype.getCardType = function () { return "长安启源 · 车辆卡片"; };
