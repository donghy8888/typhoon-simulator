# 西北太平洋台风模拟器

面向科普与教学的简化西北太平洋热带气旋路径与强度模拟网站（静态页面）。

## 打开方式

任选其一：

1. **本地静态服务（推荐）**

```bash
cd /workspace/typhoon-simulator
python3 -m http.server 8765
```

浏览器打开：http://127.0.0.1:8765/

2. **直接打开文件**

用浏览器打开 `index.html`（需能访问 Leaflet CDN：unpkg.com）。

## 使用简述

1. 在地图上点击放置台风中心，并在左侧选择**风力等级**。
2. 选择风力等级会立刻更新显示的强度与七/十/十二级风圈，但**不会**开跑；按「开始」才运动。
3. 按需调节副高（地图图层始终开启；海温为固定默认背景场；引导气流为固定默认值）。
4. 风速降到 **7 级以下**（约 &lt;13.9 m/s）后自动结束。

## 文件

- `index.html` — 页面
- `css/style.css` — 普通白灰风格样式
- `js/geo.js` — 地理域、陆地/山地、SST、副高几何
- `js/physics.js` — 运动（引导流+β漂移+副高墙跟随）与强度
- `js/app.js` — Leaflet 地图与界面逻辑

## 海温场（SST）
- 数据：NOAA OISST v2.1 月平均（PSL），1991–2020 气候态全 12 月；2025 年全年实况；2026 年已发布月（构建时含 1–11 月）。
- 网格：原生 0.25° 盒平均到 0.5°，Int16 十分之一℃ 打包于 `js/sst-clim-data.js` / `js/sst-2025-data.js` / `js/sst-2026-data.js`。
- 重建：`python3 scripts/build-sst.py`（需 `raw/sst.mon.ltm.1991-2020.nc`，可选 `raw/sst.mon.mean.nc` 或 `raw/sst_YYYY_wp.npz`，或脚本内 OPeNDAP）。
