import { WORLD } from '../config.js';

const CENTER_CELL = 4; // insanlar 4x4 parçalık (1 km) hücrelere yuvarlanır: küçük yer değişimleri yeniden hesap gerektirmez

/**
 * İnsanların çevresindeki "etkin" parçalar. Hayvanlar yalnızca burada simüle edilir;
 * yeni etkinleşen parçalar dinleyicilere bildirilir (ör. hayvan üretimi için).
 */
export class ActiveRegion {
  constructor(chunks, radius = WORLD.ACTIVE_RADIUS) {
    this.chunks = chunks;
    this.radius = radius;
    this.keys = new Map(); // etkin parça → onu kapsayan merkez sayısı
    this.centers = new Set();
    this.everActive = new Set();
    this.listeners = [];
    this.offsets = this.#ringOffsets();
  }

  /** Bir parçanın çevresinde etkin sayılan parçaların göreli konumları (bir kez hesaplanır). */
  #ringOffsets() {
    const size = this.chunks.chunkSize;
    const ring = Math.ceil(this.radius / size) + Math.ceil(CENTER_CELL / 2);
    const offsets = [];
    for (let dy = -ring; dy <= ring; dy++) {
      for (let dx = -ring; dx <= ring; dx++) {
        if (Math.hypot(dx, dy) * size <= this.radius + size * (1 + CENTER_CELL / 2)) offsets.push([dx, dy]);
      }
    }
    return offsets;
  }

  /** Kişinin bulunduğu hücrenin orta parçası. */
  #centerOf(position) {
    const { cols, rows } = this.chunks;
    const snap = (index) => Math.floor(index / CENTER_CELL) * CENTER_CELL + CENTER_CELL / 2;
    return this.chunks.keyOf(snap(this.chunks.coordX(position.x)) % cols, Math.min(rows - 1, snap(this.chunks.coordY(position.y))));
  }

  onFirstActivation(listener) {
    this.listeners.push(listener);
  }

  isActive(position) {
    return this.keys.has(this.chunks.keyAt(position));
  }

  /** Merkezin çevresindeki parçaların anahtarlarını sırayla verir. */
  #forEachAround(center, callback) {
    const { cols, rows } = this.chunks;
    const cx = center % cols;
    const cy = Math.floor(center / cols);
    for (const [dx, dy] of this.offsets) {
      const y = cy + dy;
      if (y >= 0 && y < rows) callback(this.chunks.keyOf((cx + dx + cols) % cols, y));
    }
  }

  /** Etkin parçalar, geçmişten bağımsız sabit bir sırayla (aynı tohum hep aynı sonucu versin). */
  orderedKeys() {
    const ordered = new Set();
    for (const center of this.centers) this.#forEachAround(center, (key) => ordered.add(key));
    return [...ordered];
  }

  /**
   * Aynı hücredeki insanlar tek merkez sayılır; yalnızca yeni gelen ve boşalan merkezlerin
   * çevresi güncellenir.
   */
  refresh(people) {
    const previous = this.centers;
    this.centers = new Set([...new Set(people.map((p) => this.#centerOf(p.position)))].sort((a, b) => a - b));
    const added = [...this.centers].filter((center) => !previous.has(center));

    const { keys } = this;
    for (const center of added) this.#forEachAround(center, (key) => keys.set(key, (keys.get(key) ?? 0) + 1));
    for (const center of previous) {
      if (this.centers.has(center)) continue;
      this.#forEachAround(center, (key) => {
        const count = keys.get(key) - 1;
        if (count > 0) keys.set(key, count);
        else keys.delete(key);
      });
    }
    for (const center of added) this.#forEachAround(center, (key) => this.#activateFirstTime(key));
  }

  #activateFirstTime(key) {
    if (this.everActive.has(key)) return;
    this.everActive.add(key);
    const cx = key % this.chunks.cols;
    const cy = Math.floor(key / this.chunks.cols);
    this.listeners.forEach((listener) => listener(cx, cy));
  }
}
