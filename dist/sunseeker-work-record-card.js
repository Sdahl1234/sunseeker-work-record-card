'use strict';

// ─── Region visual config (same colours as map-edit-card) ────────────────────
const WR_REGION_CONFIG = {
  region_work: {
    fill: 'rgba(34,139,34,0.40)',
    stroke: '#7CFC00',
    label: true,
  },
  region_channel: {
    fill: 'rgba(160,160,160,0.45)',
    stroke: '#b0b0b0',
    label: false,
  },
  region_forbidden: {
    fill: 'rgba(40,40,40,0.80)',
    stroke: '#888',
    label: false,
  },
  region_obstacle: {
    fill: 'rgba(240,128,128,0.50)',
    stroke: '#F08080',
    label: false,
  },
  region_placed_blank: {
    fill: 'rgba(0,100,255,0.15)',
    stroke: '#4499ff',
    label: false,
  },
  region_charger_channel: {
    fill: 'rgba(255,200,0,0.35)',
    stroke: '#FFD700',
    label: false,
  },
};

const WR_DRAW_ORDER = [
  'region_work',
  'region_charger_channel',
  'region_channel',
  'region_placed_blank',
  'region_forbidden',
  'region_obstacle',
];

// ─── Utilities ────────────────────────────────────────────────────────────────
function wrParsePoints(str) {
  if (Array.isArray(str)) return str.map(p => [Number(p[0]), Number(p[1])]);
  if (typeof str === 'string') {
    try { return JSON.parse(str).map(p => [Number(p[0]), Number(p[1])]); } catch { return []; }
  }
  return [];
}

function wrFmtDuration(secs) {
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function wrFmtDate(unixTs) {
  const d = new Date(Number(unixTs) * 1000);
  return d.toLocaleString(undefined, {
    month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

// ─── Card ─────────────────────────────────────────────────────────────────────
class SunseekerWorkRecordCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });

    this._hass = null;
    this._config = {};

    this._records = [];
    this._selectedId = null;
    this._selectedUrl = null;
    this._detail = null;
    this._loading = false;

    // canvas / view
    this._canvas = null;
    this._ctx = null;
    this._zoom = 1;
    this._panX = 0;
    this._panY = 0;
    this._bounds = { minX: -20, maxX: 20, minY: -20, maxY: 20 };
    this._drag = null;

    // dedupe keys
    this._lastRecordsKey = null;
    this._lastDetailKey = null;
    this._isDarkMode = null;

    // pagination
    this._currentPage = 1;
    this._loadingRecords = false;
    this._pageSize = 10;

    this._buildUI();
  }

  // ── Lovelace API ─────────────────────────────────────────────────────────────
  static getConfigElement() {
    return document.createElement('sunseeker-work-record-card-editor');
  }

  static getStubConfig() {
    return { entity: '' };
  }

  setConfig(config) {
    if (!config.entity) throw new Error('sunseeker-work-record-card: entity is required');
    this._config = config;
    const titleEl = this.shadowRoot.getElementById('card-title');
    if (titleEl) titleEl.textContent = config.title || 'Work Records';
    const card = this.shadowRoot.querySelector('.card');
    if (card) {
      card.classList.remove('sidebar-left', 'sidebar-right', 'sidebar-top', 'sidebar-bottom');
      card.classList.add(`sidebar-${config.sidebar_position || 'left'}`);
    }
    if (this._hass) this._tryUpdate();
  }

  set hass(hass) {
    this._hass = hass;
    this._tryUpdate();
  }

  _tryUpdate() {
    if (!this._hass || !this._config?.entity) return;

    const darkMode = this._isDarkTheme();
    if (darkMode !== this._isDarkMode) {
      this._isDarkMode = darkMode;
      this._applyTheme();
      if (this._detail) this._redraw();
      else this._redrawEmpty();
    }

    const stateObj = this._hass.states[this._config.entity];
    if (!stateObj) {
      const list = this.shadowRoot.getElementById('sb-list');
      if (list) {
        list.innerHTML = `<div class="sb-empty">\u274c Entity not found:<br><code style="font-size:10px;word-break:break-all">${this._config.entity}</code></div>`;
      }
      return;
    }

    const attrs = stateObj.attributes || {};
    const rawRecords = attrs.records;

    // Update records list when it changes
    const newRecordsKey = JSON.stringify(rawRecords ?? null);
    if (newRecordsKey !== this._lastRecordsKey) {
      this._lastRecordsKey = newRecordsKey;
      this._records = Array.isArray(rawRecords) ? rawRecords : [];
      this._renderSidebar();
      this._status(this._records.length
        ? `${this._records.length} sessions \u2014 select one to view the map`
        : 'Select a session to view the mowing map');
    }

    // Update detail map when it changes
    const detail = attrs.current_record_detail ?? null;
    const newDetailKey = detail ? JSON.stringify({
      path_len: (detail.path || []).length,
      update_time: detail.map?.update_time,
    }) : null;

    if (newDetailKey !== this._lastDetailKey) {
      this._lastDetailKey = newDetailKey;
      this._detail = detail;
      this._loading = false;
      this._renderLoadingOverlay(false);
      if (detail) {
        this._computeBounds(detail);
        this._resetView();
        this._redraw();
      } else {
        this._redrawEmpty();
      }
    }
  }

  connectedCallback() {
    this._resizeObserver = new ResizeObserver(() => this._resizeCanvas());
    this._resizeObserver.observe(this._canvasWrap);
    this._resizeCanvas();
  }

  disconnectedCallback() {
    this._resizeObserver?.disconnect();
    this._drag = null;
  }

  // ── UI Construction ───────────────────────────────────────────────────────────
  _buildUI() {
    this.shadowRoot.innerHTML = `
<style>
:host { display: block; font-family: var(--paper-font-body1_-_font-family, Roboto, sans-serif); }

.card {
  background: var(--ha-card-background, var(--card-background-color, #fff));
  border-radius: var(--ha-card-border-radius, 12px);
  box-shadow: var(--ha-card-box-shadow, 0 2px 8px rgba(0,0,0,.15));
  overflow: hidden;
  color: var(--primary-text-color, #212121);
}

.header {
  padding: 12px 14px 8px;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: .3px;
  background: var(--app-header-background-color, var(--secondary-background-color, #f5f5f5));
  border-bottom: 1px solid var(--divider-color, rgba(0,0,0,0.12));
}

.body {
  display: flex;
  height: 500px;
}

/* ── Sidebar ── */
.sidebar {
  width: 210px;
  flex-shrink: 0;
  background: var(--secondary-background-color, #f9f9f9);
  border-right: 1px solid var(--divider-color, rgba(0,0,0,0.12));
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.sb-title {
  padding: 7px 10px 5px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: .7px;
  text-transform: uppercase;
  color: var(--secondary-text-color, #757575);
  border-bottom: 1px solid var(--divider-color, rgba(0,0,0,0.08));
}
.sb-list {
  flex: 1;
  overflow-y: auto;
  padding: 4px 0;
}
.rec-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 7px 10px;
  font-size: 12px;
  cursor: pointer;
  border-radius: 4px;
  margin: 1px 4px;
  color: var(--primary-text-color, #212121);
  border: 1px solid transparent;
}
.rec-item:hover { background: rgba(127,127,127,0.15); }
.rec-item.sel   {
  background: rgba(3,169,244,0.15);
  border-color: rgba(3,169,244,0.45);
}
.rec-date { font-size: 12px; font-weight: 600; }
.rec-meta { font-size: 11px; color: var(--secondary-text-color, #757575); }
.rec-ok   { font-size: 10px; color: #2e7d32; }
.rec-fail { font-size: 10px; color: #c62828; }
.sb-empty {
  font-size: 12px;
  color: var(--secondary-text-color, #757575);
  padding: 12px 10px;
}
.sb-actions {
  display: flex;
  gap: 4px;
  padding: 5px 6px;
  border-top: 1px solid var(--divider-color, rgba(0,0,0,0.08));
  flex-shrink: 0;
}
.sb-btn {
  flex: 1;
  padding: 5px 4px;
  border-radius: 5px;
  border: 1px solid var(--divider-color, rgba(0,0,0,0.2));
  background: rgba(127,127,127,0.08);
  color: var(--primary-text-color, #212121);
  font-size: 11px;
  cursor: pointer;
  text-align: center;
  white-space: nowrap;
}
.sb-btn:hover:not(:disabled) { background: rgba(127,127,127,0.18); }
.sb-btn:disabled { opacity: 0.4; cursor: default; }
.sb-btn.primary { border-color: rgba(3,169,244,0.6); color: var(--primary-color, #03A9F4); }

/* ── Canvas area ── */
.canvas-wrap {
  flex: 1;
  position: relative;
  background: var(--sunseeker-map-bg, #0d200d);
  overflow: hidden;
}
canvas {
  display: block;
  width: 100%;
  height: 100%;
}
.loading-overlay {
  display: none;
  position: absolute;
  inset: 0;
  align-items: center;
  justify-content: center;
  background: var(--sunseeker-map-overlay-bg, rgba(0,0,0,0.45));
  font-size: 13px;
  color: var(--sunseeker-map-overlay-text, #fff);
  letter-spacing: .3px;
}
.loading-overlay.on { display: flex; }

/* ── Status bar ── */
.statusbar {
  padding: 3px 12px;
  font-size: 11px;
  color: var(--secondary-text-color, rgba(0,0,0,0.54));
  background: var(--secondary-background-color, rgba(0,0,0,0.03));
  border-top: 1px solid var(--divider-color, rgba(0,0,0,0.08));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

::-webkit-scrollbar { width: 5px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: rgba(127,127,127,0.35); border-radius: 3px; }

/* ── Sidebar position variants ── */
.card.sidebar-right .body {
  flex-direction: row-reverse;
}
.card.sidebar-right .sidebar {
  border-right: none;
  border-left: 1px solid var(--divider-color, rgba(0,0,0,0.12));
}
.card.sidebar-top .body    { flex-direction: column; }
.card.sidebar-bottom .body { flex-direction: column-reverse; }
.card.sidebar-top .sidebar,
.card.sidebar-bottom .sidebar {
  width: 100%;
  height: 90px;
  flex-direction: row;
  border-right: none;
  border-bottom: 1px solid var(--divider-color, rgba(0,0,0,0.12));
}
.card.sidebar-bottom .sidebar {
  border-bottom: none;
  border-top: 1px solid var(--divider-color, rgba(0,0,0,0.12));
}
.card.sidebar-top .sb-title,
.card.sidebar-bottom .sb-title { display: none; }
.card.sidebar-top .sb-list,
.card.sidebar-bottom .sb-list {
  display: flex;
  flex-direction: row;
  overflow-x: auto;
  overflow-y: hidden;
  padding: 4px;
  gap: 4px;
}
.card.sidebar-top .sb-list::-webkit-scrollbar,
.card.sidebar-bottom .sb-list::-webkit-scrollbar { height: 3px; width: 0; }
.card.sidebar-top .rec-item,
.card.sidebar-bottom .rec-item {
  flex-shrink: 0;
  min-width: 120px;
  max-width: 160px;
}
.card.sidebar-top .sb-actions,
.card.sidebar-bottom .sb-actions {
  flex-direction: column;
  border-top: none;
  border-left: 1px solid var(--divider-color, rgba(0,0,0,0.08));
  padding: 4px;
  width: auto;
  gap: 4px;
  justify-content: center;
}
.card.sidebar-top .sb-btn,
.card.sidebar-bottom .sb-btn {
  flex: unset;
  padding: 5px 8px;
}
</style>

<div class="card sidebar-left">
  <div class="header" id="card-title">Work Records</div>
  <div class="body">
    <div class="sidebar">
      <div class="sb-title">Sessions</div>
      <div class="sb-list" id="sb-list"></div>
      <div class="sb-actions">
        <button class="sb-btn" id="btn-refresh" title="Reload from scratch">&#8635; Refresh</button>
        <button class="sb-btn primary" id="btn-more" title="Load next 10 sessions">+ More</button>
      </div>
    </div>
    <div class="canvas-wrap" id="canvas-wrap">
      <canvas id="map-canvas"></canvas>
      <div class="loading-overlay" id="loading-overlay">&#9203; Loading map data&hellip;</div>
    </div>
  </div>
  <div class="statusbar" id="statusbar">Select a session to view the mowing map</div>
</div>
`;

    this._canvasWrap = this.shadowRoot.getElementById('canvas-wrap');
    this._canvas = this.shadowRoot.getElementById('map-canvas');
    this._ctx = this._canvas.getContext('2d');

    this.shadowRoot.getElementById('btn-refresh').addEventListener('click', () => this._refreshRecords());
    this.shadowRoot.getElementById('btn-more').addEventListener('click', () => this._loadMoreRecords());

    this._canvas.addEventListener('wheel',      e => this._onWheel(e),      { passive: false });
    this._canvas.addEventListener('mousedown',  e => this._onMouseDown(e));
    this._canvas.addEventListener('mousemove',  e => this._onMouseMove(e));
    this._canvas.addEventListener('mouseup',    () => { this._drag = null; });
    this._canvas.addEventListener('mouseleave', () => { this._drag = null; });

    this._redrawEmpty();
  }

  // ── Sidebar rendering ─────────────────────────────────────────────────────────
  _renderSidebar() {
    const list = this.shadowRoot.getElementById('sb-list');
    if (!this._records || this._records.length === 0) {
      list.innerHTML = '<div class="sb-empty">No records available</div>';
      return;
    }
    list.innerHTML = this._records.map(r => {
      const sel = r.id === this._selectedId ? ' sel' : '';
      const dur = wrFmtDuration(Number(r.time || 0));
      const area = Math.round(Number(r.area || 0));
      const ok = r.normalDone
        ? '<span class="rec-ok">&#10003;&nbsp;Completed</span>'
        : '<span class="rec-fail">&#10007;&nbsp;Interrupted</span>';
      return `<div class="rec-item${sel}" data-id="${r.id}" data-url="${r.url || ''}">
        <span class="rec-date">${wrFmtDate(r.start)}</span>
        <span class="rec-meta">${area} m&#178;  &middot;  ${dur}</span>
        ${ok}
      </div>`;
    }).join('');

    list.querySelectorAll('.rec-item').forEach(el => {
      el.addEventListener('click', () => {
        const id = el.dataset.id;
        const url = el.dataset.url;
        if (!url) return;
        this._selectRecord(id, url);
      });
    });
  }

  _selectRecord(id, url) {
    if (this._selectedId === id && this._detail) return;
    this._selectedId = id;
    this._selectedUrl = url;
    this._detail = null;
    this._lastDetailKey = null;
    this._loading = true;
    this._renderLoadingOverlay(true);
    this._renderSidebar();
    this._status(`Loading record ${id}\u2026`);

    if (!this._hass) return;
    this._hass.callService('sunseeker', 'load_work_record', {
      entity_id: this._config.entity,
      url: url,
    }).catch(err => {
      this._loading = false;
      this._renderLoadingOverlay(false);
      this._status(`\u274C Service error: ${err.message || err}`);
    });
  }

  _refreshRecords() {
    if (this._loadingRecords) return;
    this._currentPage = 1;
    this._lastRecordsKey = null;  // force re-render when attribute updates
    this._callGetWorkRecords(1, false);
  }

  _loadMoreRecords() {
    if (this._loadingRecords) return;
    const nextPage = this._currentPage + 1;
    this._callGetWorkRecords(nextPage, true);
  }

  _callGetWorkRecords(page, append) {
    if (!this._hass) return;
    this._loadingRecords = true;
    this._setButtonsDisabled(true);
    this._status(append ? `Loading more sessions\u2026` : `Refreshing sessions\u2026`);
    this._hass.callService('sunseeker', 'get_work_records', {
      entity_id: this._config.entity,
      pos: page,
      count: this._pageSize,
      append: append,
    }).then(() => {
      this._currentPage = page;
    }).catch(err => {
      this._status(`\u274C ${err.message || err}`);
    }).finally(() => {
      this._loadingRecords = false;
      this._setButtonsDisabled(false);
    });
  }

  _setButtonsDisabled(disabled) {
    const r = this.shadowRoot.getElementById('btn-refresh');
    const m = this.shadowRoot.getElementById('btn-more');
    if (r) r.disabled = disabled;
    if (m) m.disabled = disabled;
  }

  _renderLoadingOverlay(on) {
    const el = this.shadowRoot.getElementById('loading-overlay');
    if (el) el.classList.toggle('on', on);
  }

  _status(msg) {
    const el = this.shadowRoot.getElementById('statusbar');
    if (el) el.textContent = msg;
  }

  // ── Canvas ────────────────────────────────────────────────────────────────────
  _resizeCanvas() {
    const wrap = this._canvasWrap;
    if (!wrap) return;
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    if (w < 1 || h < 1) return;
    this._canvas.width  = w;
    this._canvas.height = h;
    if (this._detail) this._redraw();
    else this._redrawEmpty();
  }

  _redrawEmpty() {
    const ctx = this._ctx;
    if (!ctx) return;
    const cw = this._canvas.width, ch = this._canvas.height;
    const palette = this._getCanvasPalette();
    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = palette.background;
    ctx.fillRect(0, 0, cw, ch);
    ctx.fillStyle = palette.emptyText;
    ctx.font = '13px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Select a session from the list', cw / 2, ch / 2);
    ctx.textAlign = 'left';
  }

  _computeBounds(detail) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    const upd = (x, y) => {
      if (!isFinite(x) || !isFinite(y)) return;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
    };
    const mapData = detail.map || {};
    for (const t of WR_DRAW_ORDER) {
      for (const r of (mapData[t] || [])) {
        const pts = wrParsePoints(r.points);
        for (const [x, y] of pts) upd(x, y);
      }
    }
    for (const [x, y] of (detail.path || [])) upd(x, y);
    if (detail.charge_pos?.point) upd(...detail.charge_pos.point.slice(0, 2));
    if (detail.robot_pos?.point) upd(...detail.robot_pos.point.slice(0, 2));
    if (!isFinite(x0)) { x0 = -20; x1 = 20; y0 = -20; y1 = 20; }
    const px = Math.max((x1 - x0) * 0.07, 0.5);
    const py = Math.max((y1 - y0) * 0.07, 0.5);
    this._bounds = { minX: x0 - px, maxX: x1 + px, minY: y0 - py, maxY: y1 + py };
  }

  _resetView() { this._zoom = 1; this._panX = 0; this._panY = 0; }

  _getViewTransform() {
    const { minX, maxX, minY, maxY } = this._bounds;
    const cw = this._canvas.width;
    const ch = this._canvas.height;
    const rangeX = Math.max(maxX - minX, 1e-9);
    const rangeY = Math.max(maxY - minY, 1e-9);
    const scale = Math.min(cw / rangeX, ch / rangeY);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    return { cw, ch, scale, cx, cy };
  }

  _m2c(mx, my) {
    const { cw, ch, scale, cx, cy } = this._getViewTransform();
    const bx = (mx - cx) * scale;
    const by = (cy - my) * scale;
    return [
      bx * this._zoom + cw / 2 + this._panX,
      by * this._zoom + ch / 2 + this._panY,
    ];
  }

  _redraw() {
    const ctx = this._ctx;
    if (!ctx || !this._detail) { this._redrawEmpty(); return; }
    const cw = this._canvas.width, ch = this._canvas.height;
    const palette = this._getCanvasPalette();
    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = palette.background;
    ctx.fillRect(0, 0, cw, ch);

    const mapData = this._detail.map || {};

    // Draw regions
    for (const t of WR_DRAW_ORDER) {
      const cfg = WR_REGION_CONFIG[t];
      if (!cfg) continue;
      for (const r of (mapData[t] || [])) {
        const pts = wrParsePoints(r.points);
        if (pts.length < 2) continue;
        this._drawPoly(ctx, pts, cfg.fill, cfg.stroke);
        if (cfg.label && r.name) this._drawLabel(ctx, pts, r.name, palette.labelText);
      }
    }

    // Draw mowing path
    const path = this._detail.path || [];
    if (path.length > 1) {
      ctx.beginPath();
      ctx.strokeStyle = '#7CFC00';
      ctx.lineWidth = 1.5 * this._zoom;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const [sx, sy] = this._m2c(path[0][0], path[0][1]);
      ctx.moveTo(sx, sy);
      for (let i = 1; i < path.length; i++) {
        const [px, py] = this._m2c(path[i][0], path[i][1]);
        ctx.lineTo(px, py);
      }
      ctx.stroke();
    }

    // Draw charger marker
    const charger = this._detail.charge_pos?.point;
    if (charger) {
      const [cx2, cy2] = this._m2c(charger[0], charger[1]);
      ctx.beginPath();
      ctx.arc(cx2, cy2, 8, 0, Math.PI * 2);
      ctx.fillStyle = '#FFD700';
      ctx.fill();
      ctx.strokeStyle = '#FFA500';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = '#000';
      ctx.font = 'bold 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('\u26A1', cx2, cy2);
      ctx.textAlign = 'left';
    }

    // Draw robot end-position marker
    const robot = this._detail.robot_pos?.point;
    if (robot) {
      const [rx, ry] = this._m2c(robot[0], robot[1]);
      ctx.beginPath();
      ctx.arc(rx, ry, 8, 0, Math.PI * 2);
      ctx.fillStyle = '#03A9F4';
      ctx.fill();
      ctx.strokeStyle = '#0077cc';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('\uD83E\uDD16', rx, ry);
      ctx.textAlign = 'left';
    }

    // Info label (bottom-right)
    const rec = this._records.find(r => r.id === this._selectedId);
    if (rec) {
      const dur = wrFmtDuration(Number(rec.time || 0));
      const area = Math.round(Number(rec.area || 0));
      const label = `${wrFmtDate(rec.start)}  \u00B7  ${area} m\u00B2  \u00B7  ${dur}`;
      ctx.font = '10px sans-serif';
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = palette.infoBackground;
      ctx.fillRect(cw - tw - 18, ch - 22, tw + 14, 18);
      ctx.fillStyle = palette.infoText;
      ctx.textAlign = 'right';
      ctx.fillText(label, cw - 6, ch - 9);
      ctx.textAlign = 'left';
    }
  }

  _drawPoly(ctx, pts, fill, stroke) {
    if (pts.length < 2) return;
    ctx.beginPath();
    const [sx, sy] = this._m2c(pts[0][0], pts[0][1]);
    ctx.moveTo(sx, sy);
    for (let i = 1; i < pts.length; i++) {
      const [px, py] = this._m2c(pts[i][0], pts[i][1]);
      ctx.lineTo(px, py);
    }
    ctx.closePath();
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  _drawLabel(ctx, pts, name, textColor) {
    if (!pts.length) return;
    let cx = 0, cy = 0;
    for (const [x, y] of pts) { cx += x; cy += y; }
    cx /= pts.length; cy /= pts.length;
    const [px, py] = this._m2c(cx, cy);
    ctx.font = '11px sans-serif';
    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(name, px, py);
    ctx.textAlign = 'left';
  }

  _isDarkTheme() {
    const darkMode = this._hass?.themes?.darkMode;
    if (typeof darkMode === 'boolean') return darkMode;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;
  }

  _getCanvasPalette() {
    if (this._isDarkTheme()) {
      return {
        background: '#000000',
        emptyText: 'rgba(255,255,255,0.24)',
        labelText: 'rgba(255,255,255,0.88)',
        infoBackground: 'rgba(0,0,0,0.62)',
        infoText: 'rgba(255,255,255,0.74)',
        overlayBackground: 'rgba(0,0,0,0.52)',
        overlayText: '#fff',
      };
    }

    return {
      background: '#ffffff',
      emptyText: 'rgba(0,0,0,0.44)',
      labelText: 'rgba(24,42,20,0.92)',
      infoBackground: 'rgba(255,255,255,0.86)',
      infoText: 'rgba(0,0,0,0.78)',
      overlayBackground: 'rgba(255,255,255,0.78)',
      overlayText: 'rgba(0,0,0,0.84)',
    };
  }

  _applyTheme() {
    const palette = this._getCanvasPalette();
    this.style.setProperty('--sunseeker-map-bg', palette.background);
    this.style.setProperty('--sunseeker-map-overlay-bg', palette.overlayBackground);
    this.style.setProperty('--sunseeker-map-overlay-text', palette.overlayText);
  }

  // ── Zoom / Pan ────────────────────────────────────────────────────────────────
  _onWheel(e) {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    const rect = this._canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    this._panX = (this._panX - mx) * factor + mx;
    this._panY = (this._panY - my) * factor + my;
    this._zoom = Math.max(0.3, Math.min(60, this._zoom * factor));
    this._redraw();
  }

  _onMouseDown(e) {
    if (e.button !== 0) return;
    this._drag = { sx: e.clientX, sy: e.clientY, spx: this._panX, spy: this._panY };
  }

  _onMouseMove(e) {
    if (!this._drag) return;
    this._panX = this._drag.spx + (e.clientX - this._drag.sx);
    this._panY = this._drag.spy + (e.clientY - this._drag.sy);
    this._redraw();
  }
}

// ─── Editor ───────────────────────────────────────────────────────────────────
class SunseekerWorkRecordCardEditor extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._config = {};
    this._hass = null;
    this._built = false;
  }

  setConfig(config) {
    this._config = config || {};
    if (this._built) this._refresh();
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._built) this._build();
  }

  _build() {
    this._built = true;
    this.shadowRoot.innerHTML = `
<style>
  .form { display: flex; flex-direction: column; gap: 16px; padding: 16px; }
  label { font-size: 12px; font-weight: 500; color: var(--secondary-text-color, #757575); margin-bottom: 2px; display: block; }
  input[type=text] {
    width: 100%; box-sizing: border-box;
    padding: 8px 10px; border-radius: 6px; border: 1px solid var(--divider-color, rgba(0,0,0,0.2));
    background: var(--card-background-color, #fff); color: var(--primary-text-color, #212121);
    font-size: 14px;
  }
  input[type=text]:focus { outline: 2px solid var(--primary-color, #03a9f4); border-color: transparent; }
  select {
    width: 100%; box-sizing: border-box;
    padding: 8px 10px; border-radius: 6px; border: 1px solid var(--divider-color, rgba(0,0,0,0.2));
    background: var(--card-background-color, #fff); color: var(--primary-text-color, #212121);
    font-size: 14px;
  }
</style>
<div class="form">
  <div>
    <label>Entity (Work Records sensor)</label>
    <div id="entity-picker-wrap"></div>
  </div>
  <div>
    <label>Card title</label>
    <input type="text" id="title-input" placeholder="Work Records" />
  </div>
  <div>
    <label>Session list position</label>
    <select id="position-select">
      <option value="left">Left (default)</option>
      <option value="right">Right</option>
      <option value="top">Top</option>
      <option value="bottom">Bottom</option>
    </select>
  </div>
  <div>
    Version 1.0.2
  </div>

</div>`;

    // Inject ha-entity-picker
    const wrap = this.shadowRoot.getElementById('entity-picker-wrap');
    const picker = document.createElement('ha-entity-picker');
    picker.hass = this._hass;
    picker.allowCustomEntity = false;
    picker.label = 'Sensor entity';
    picker.addEventListener('value-changed', e => {
      this._config = { ...this._config, entity: e.detail.value };
      this._fire();
    });
    this._picker = picker;
    wrap.appendChild(picker);

    const titleInput = this.shadowRoot.getElementById('title-input');
    titleInput.addEventListener('change', e => {
      this._config = { ...this._config, title: e.target.value || undefined };
      this._fire();
    });
    this._titleInput = titleInput;

    const positionSelect = this.shadowRoot.getElementById('position-select');
    positionSelect.addEventListener('change', e => {
      const val = e.target.value;
      this._config = { ...this._config, sidebar_position: val === 'left' ? undefined : val };
      this._fire();
    });
    this._positionSelect = positionSelect;

    this._refresh();
  }

  _refresh() {
    if (this._picker) {
      this._picker.hass = this._hass;
      this._picker.value = this._config.entity || '';
    }
    if (this._titleInput) {
      this._titleInput.value = this._config.title || '';
    }
    if (this._positionSelect) {
      this._positionSelect.value = this._config.sidebar_position || 'left';
    }
  }

  _fire() {
    this.dispatchEvent(new CustomEvent('config-changed', {
      detail: { config: this._config },
      bubbles: true,
      composed: true,
    }));
  }
}

customElements.define('sunseeker-work-record-card', SunseekerWorkRecordCard);
customElements.define('sunseeker-work-record-card-editor', SunseekerWorkRecordCardEditor);

window.customCards = window.customCards || [];
window.customCards.push({
  type: 'sunseeker-work-record-card',
  name: 'Sunseeker Work Record Card',
  description: 'Displays mowing session history and path map for Sunseeker X models',
});
