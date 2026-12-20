"use strict";

class TuvaMap {
  constructor({ container, canvas, data, showModern, opacity, onDraw, onRegionClick, onTilesUnavailable, onTilesDenied }) {
    this.container = container;
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.data = data;
    this.onDraw = onDraw;
    this.onRegionClick = onRegionClick;
    this.onTilesUnavailable = onTilesUnavailable;
    this.camera = { center: [0.76, 0.33], zoom: 6 };
    this.showModern = showModern;
    this.onTilesDenied = onTilesDenied;
    this.tileRequests = new AbortController();
    this.showHistoric = true;
    this.showRegion = false;
    this.regionSelected = false;
    this.opacity = opacity;
    this.tiles = new Map();
    this.raster = new Image();
    this.raster.onload = () => this.redraw();
    this.raster.src = data.raster.image;

    this.bindInput();
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(container);
  }

  get worldPixels() {
    return 256 * 2 ** this.camera.zoom;
  }

  pixel([x, y]) {
    const { center } = this.camera;
    return [this.width / 2 + (x - center[0]) * this.worldPixels,
            this.height / 2 + (y - center[1]) * this.worldPixels];
  }

  world([x, y]) {
    const { center } = this.camera;
    return [center[0] + (x - this.width / 2) / this.worldPixels,
            center[1] + (y - this.height / 2) / this.worldPixels];
  }

  resize() {
    const { clientWidth: width, clientHeight: height } = this.container;
    const first = !this.width;
    this.width = width;
    this.height = height;
    this.ratio = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(width * this.ratio);
    this.canvas.height = Math.round(height * this.ratio);
    if (first) this.home();
    this.redraw();
  }

  jump(center, zoom) {
    this.camera = {
      center: center.map(value => Math.max(0, Math.min(1, value))),
      zoom: Math.max(2, Math.min(16, zoom))
    };
    this.redraw();
  }

  stopFlight() {
    cancelAnimationFrame(this.flight);
    this.cameraMoving = false;
    this.redraw();
  }

  home(animate = false) {
    const [[x0, y0], [x1, y1]] = this.data.raster.bounds;
    const mapWidth = Math.max(120, this.width - (this.width < 550 ? 52 : 98));
    const mapHeight = Math.max(120, this.height - 64);
    const factor = Math.min(mapWidth / (x1 - x0), mapHeight / (y1 - y0));
    const center = [(x0 + x1) / 2, (y0 + y1) / 2];
    const zoom = Math.log2(factor / 256);
    if (animate) this.focus(center, zoom);
    else {
      this.stopFlight();
      this.jump(center, zoom);
    }
  }

  focus(point, zoom) {
    this.stopFlight();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      this.jump(point, zoom);
      return;
    }
    const start = this.camera;
    const distance = Math.hypot(point[0] - start.center[0], point[1] - start.center[1]);
    if (distance < 1e-9 && Math.abs(zoom - start.zoom) < 1e-9) return;
    const viewport = Math.min(this.width, this.height);
    const travelZoom = distance > 0 ? Math.log2(viewport / (256 * distance)) : zoom;
    const wideZoom = Math.max(2, Math.min(travelZoom, start.zoom, zoom));
    const longTrip = wideZoom < Math.min(start.zoom, zoom) - 0.25;
    const duration = longTrip ? 1200 : 850;
    const ease = amount => (1 - Math.cos(Math.PI * Math.max(0, Math.min(1, amount)))) / 2;
    const mix = (from, to, amount) => from + (to - from) * amount;
    const startTime = performance.now();
    const step = time => {
      const t = Math.min(1, (time - startTime) / duration);
      this.cameraMoving = t < 1;
      const progress = ease(longTrip ? (t - 0.15) / 0.7 : t);
      const center = start.center.map((value, axis) => mix(value, point[axis], progress));
      let level = mix(start.zoom, zoom, progress);
      if (longTrip) {
        level = t < 0.5
          ? mix(start.zoom, wideZoom, ease(2 * t))
          : mix(wideZoom, zoom, ease(2 * t - 1));
      }
      this.jump(center, level);
      if (t < 1) this.flight = requestAnimationFrame(step);
    };
    this.flight = requestAnimationFrame(step);
  }

  zoomBy(amount, anchor = [this.width / 2, this.height / 2]) {
    this.stopFlight();
    const target = Math.max(2, Math.min(16, this.camera.zoom + amount));
    const before = this.world(anchor);
    const scale = 256 * 2 ** target;
    this.jump([before[0] - (anchor[0] - this.width / 2) / scale,
               before[1] - (anchor[1] - this.height / 2) / scale], target);
  }

  redraw() {
    if (this.frame || !this.width) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  draw() {
    this.ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    this.ctx.clearRect(0, 0, this.width, this.height);
    if (this.showModern) this.drawTiles();
    this.drawRaster();
    this.drawRegion();
    this.onDraw();
  }

  drawRaster() {
    if (!this.showHistoric || !this.opacity || !this.raster.naturalWidth) return;
    const [[left, top], [right, bottom]] = this.data.raster.bounds.map(point => this.pixel(point));
    this.ctx.globalAlpha = this.opacity;
    this.ctx.drawImage(this.raster, left, top, right - left, bottom - top);
    this.ctx.globalAlpha = 1;
  }

  getTile(z, x, y) {
    const key = z + "/" + x + "/" + y;
    const existing = this.tiles.get(key);
    if (existing) return existing;

    const tile = { state: "loading" };
    this.tiles.set(key, tile);
    if (this.tiles.size > 180) {
      const oldest = this.tiles.keys().next().value;
      this.tiles.get(oldest).image?.close();
      this.tiles.delete(oldest);
    }
    this.loadTile(key, tile, AbortSignal.any([this.tileRequests.signal, AbortSignal.timeout(8000)]));
    return tile;
  }

  async loadTile(key, tile, signal) {
    try {
      const response = await fetch("https://tile.openstreetmap.org/" + key + ".png", { signal });
      if ([401, 403, 429].includes(response.status)) {
        this.showModern = false;
        this.tileRequests.abort();
        this.onTilesDenied();
        this.redraw();
        return;
      }
      if (!response.ok || !response.headers.get("content-type")?.startsWith("image/png")) {
        throw new Error("Invalid map tile response");
      }
      const image = await createImageBitmap(await response.blob());
      if (this.tiles.get(key) !== tile) {
        image.close();
        return;
      }
      tile.image = image;
      tile.state = "ready";
    } catch {
      tile.state = "failed";
    }
    this.redraw();
  }

  drawTiles() {
    const z = Math.floor(this.camera.zoom);
    const count = 2 ** z;
    const [[left, top], [right, bottom]] = [this.world([0, 0]), this.world([this.width, this.height])];
    const size = this.worldPixels / count;
    let ready = 0;
    let loading = 0;
    let failed = 0;
    for (let y = Math.max(0, Math.floor(top * count)); y < Math.min(count, Math.ceil(bottom * count)); y += 1) {
      for (let x = Math.max(0, Math.floor(left * count)); x < Math.min(count, Math.ceil(right * count)); x += 1) {
        const key = z + "/" + x + "/" + y;
        const tile = this.cameraMoving ? this.tiles.get(key) : this.getTile(z, x, y);
        if (!tile) continue;
        if (tile.state === "ready") {
          const [px, py] = this.pixel([x / count, y / count]);
          this.ctx.drawImage(tile.image, Math.floor(px), Math.floor(py), Math.ceil(px + size) - Math.floor(px), Math.ceil(py + size) - Math.floor(py));
          ready += 1;
        } else if (tile.state === "loading") {
          loading += 1;
        } else {
          failed += 1;
        }
      }
    }
    this.onTilesUnavailable(failed > 0 && ready === 0 && loading === 0, ready > 0);
  }

  retryTiles() {
    for (const [key, tile] of this.tiles) {
      if (tile.state === "failed") this.tiles.delete(key);
    }
    this.redraw();
  }

  drawRegion() {
    this.regionPath = null;
    if (!this.showRegion) return;
    const path = new Path2D();
    for (const ring of this.data.border) {
      ring.forEach((point, i) => {
        const [x, y] = this.pixel(point);
        if (i === 0) path.moveTo(x, y);
        else path.lineTo(x, y);
      });
      path.closePath();
    }
    this.regionPath = path;
    this.ctx.fillStyle = this.regionSelected ? "#ad4f3b34" : "#ad4f3b20";
    this.ctx.strokeStyle = "#a44130";
    this.ctx.lineWidth = this.regionSelected ? 2.5 : 1.6;
    this.ctx.fill(path, "evenodd");
    this.ctx.stroke(path);
  }

  regionAt(x, y) {
    return this.regionPath && this.ctx.isPointInPath(this.regionPath, x * this.ratio, y * this.ratio, "evenodd");
  }

  bindInput() {
    const canvas = this.canvas;
    canvas.addEventListener("wheel", event => {
      event.preventDefault();
      const bounds = canvas.getBoundingClientRect();
      this.zoomBy(event.deltaY < 0 ? 0.5 : -0.5, [event.clientX - bounds.left, event.clientY - bounds.top]);
    }, { passive: false });
    canvas.addEventListener("pointerdown", event => {
      if (this.drag || event.button !== 0) return;
      this.stopFlight();
      this.drag = { id: event.pointerId, x: event.clientX, y: event.clientY, center: this.camera.center, moved: false };
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener("pointermove", event => {
      const drag = this.drag;
      if (!drag) {
        canvas.classList.toggle("region-hover", Boolean(this.regionAt(event.offsetX, event.offsetY)));
        return;
      }
      if (drag.id !== event.pointerId) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      canvas.classList.add("dragging");
      this.jump([drag.center[0] - dx / this.worldPixels, drag.center[1] - dy / this.worldPixels], this.camera.zoom);
    });
    const endDrag = event => {
      if (!this.drag || this.drag.id !== event.pointerId) return;
      const { moved } = this.drag;
      this.drag = null;
      canvas.classList.remove("dragging");
      if (event.type === "pointerup" && !moved && this.regionAt(event.offsetX, event.offsetY)) this.onRegionClick();
    };
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
    canvas.addEventListener("lostpointercapture", endDrag);

    const movement = { ArrowLeft: [-75, 0], ArrowRight: [75, 0], ArrowUp: [0, -75], ArrowDown: [0, 75] };
    canvas.addEventListener("keydown", event => {
      if (event.key === "+" || event.key === "=" || event.key === "-") {
        event.preventDefault();
        this.zoomBy(event.key === "-" ? -1 : 1);
      } else if (movement[event.key]) {
        event.preventDefault();
        this.stopFlight();
        const center = this.camera.center.map((value, axis) => value + movement[event.key][axis] / this.worldPixels);
        this.jump(center, this.camera.zoom);
      }
    });
  }
}


