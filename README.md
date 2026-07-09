# sunseeker-work-record-card

A custom Lovelace card for the [Sunseeker](https://www.home-assistant.io/integrations/sunseeker/) integration that displays a paginated history of mowing sessions alongside an interactive map of each session's mowing path.

<img width="1609" height="491" alt="image" src="https://github.com/user-attachments/assets/d9db6619-7991-4020-89c5-703bf570f499" />

---

## Features

- **Session list** — shows up to 10 mowing sessions at a time, each with its start date/time, area covered (m²), duration, and a completed / interrupted status badge.
- **Paginated loading** — a *+ More* button fetches the next page of sessions from the mower without discarding the ones already shown. A *Refresh* button reloads from the beginning.
- **Interactive path map** — selecting a session renders its recorded GPS path on a canvas, overlaid on the zone map (work regions, channel regions, forbidden zones, obstacle zones, charger channel, and placed-blank regions), all colour-coded for quick orientation.
- **Charger & robot markers** — the charger dock position (⚡) and the robot's final position (🤖) are drawn as distinct coloured markers on the map.
- **Zoom & pan** — scroll-wheel to zoom in/out, click-drag to pan around the map. Zoom range is 0.3 × – 60 ×.
- **Session info overlay** — the selected session's date, area, and duration are displayed in a translucent label in the bottom-right corner of the map.
- **Configurable sidebar position** — the session list can be placed on the left (default), right, top, or bottom of the map area.
- **Visual editor** — full support for the Lovelace UI editor; no YAML required.

---

## Requirements

- Home Assistant with the **Sunseeker** integration configured.
- The integration must expose a sensor entity whose attributes include `records` (the session list) and `current_record_detail` (the detail loaded for the selected session).

---

## Installation

1. Copy `sunseeker-work-record-card.js` into your `/config/www/sunseeker-work-record-card/` directory (or any subfolder of `www/`).
2. Add the resource in **Settings → Dashboards → Resources**:
   - URL: `/local/sunseeker-work-record-card/sunseeker-work-record-card.js`
   - Resource type: **JavaScript module**
3. Reload your browser or the Lovelace resources.

---

## Configuration

| Key | Type | Default | Description |
|---|---|---|---|
| `entity` | `string` | **required** | Entity ID of the Sunseeker work-records sensor (e.g. `sensor.sunseeker_work_records`). |
| `title` | `string` | `"Work Records"` | Card header title. |
| `sidebar_position` | `string` | `"left"` | Where the session list is rendered. One of `left`, `right`, `top`, `bottom`. |

### Minimal YAML example

```yaml
type: custom:sunseeker-work-record-card
entity: sensor.sunseeker_work_records
```

### Full YAML example

```yaml
type: custom:sunseeker-work-record-card
entity: sensor.sunseeker_work_records
title: Mowing History
sidebar_position: right
```

---

## Version history

| Version | Notes |
|---|---|
| 1.0.2 | Current release |
| 1.0.1 | Previous release |

### Current release (1.0.2)

- Added theme-aware map styling for better dashboard integration.
- Map background is now pure black in dark mode.
- Map background is now pure white in light mode.
- Tuned overlay and label contrast so map details remain readable in both modes.

