import { SIM } from '../config.js';
import { clamp } from './MathUtils.js';
import { Camera } from '../render/Camera.js';
import { Renderer } from '../render/Renderer.js';
import { InputController } from '../ui/InputController.js';
import { Selection } from '../ui/Selection.js';
import { Sidebar } from '../ui/Sidebar.js';
import { AnimalWindow } from '../ui/AnimalWindow.js';
import { GroupWindow } from '../ui/GroupWindow.js';
import { HomeWindow } from '../ui/HomeWindow.js';
import { PlantWindow } from '../ui/PlantWindow.js';
import { ProductionWindow } from '../ui/ProductionWindow.js';
import { CharacterWindow } from '../ui/character/CharacterWindow.js';
import { DevPanel } from '../ui/dev/DevPanel.js';
import { FpsMeter } from '../ui/FpsMeter.js';
import { OverlayLegend } from '../ui/OverlayLegend.js';
import { SettingsWindow } from '../ui/SettingsWindow.js';
import { WeatherMapControl } from '../ui/WeatherMapControl.js';
import { WeatherProbe } from '../ui/WeatherProbe.js';
import { DisplaySettings } from '../settings/DisplaySettings.js';
import { WeatherDevSection } from '../ui/dev/WeatherDevSection.js';
import { CloudField } from '../render/CloudField.js';
import { OverviewLayer } from '../render/OverviewLayer.js';
import { FastForward } from './FastForward.js';
import { breathe, LoadStage, runInSteps } from './LoadStage.js';
import { WorldBuilder } from './WorldBuilder.js';

const UI_REFRESH_MS = 200;
const START_VIEW_METERS = 1500;

/** Uygulamanın kompozisyon kökü ve ana döngüsü. */
export class Game {
  /**
   * Gezegeni aşama aşama kurar (yükleme ekranı `onProgress(aşama, 0..1)` ile izler), sonra oyunu açar.
   * @param {{canvas, sidebar, planet: import('../world/PlanetSettings.js').PlanetSettings, onProgress?}} options
   */
  static async create({ canvas, sidebar, planet, onProgress = () => {} }) {
    const built = await WorldBuilder.buildAsync(planet, onProgress);
    const overview = new OverviewLayer(built.world);
    await runInSteps(overview.preparing(), LoadStage.OVERVIEW, onProgress);
    const clouds = await runInSteps(CloudField.building(), LoadStage.CLOUDS, onProgress);
    onProgress(LoadStage.SCREEN, 0);
    await breathe();
    const game = new Game({ canvas, sidebar, built, prepared: { overview, clouds } });
    onProgress(LoadStage.SCREEN, 1);
    return game;
  }

  /** `built`: WorldBuilder'ın kurduğu dünya; `prepared`: önceden hazırlanmış çizim parçaları. */
  constructor({ canvas, sidebar, built, prepared = {} }) {
    const { rng, clock, calendar, log, world, start } = built;
    Object.assign(this, { rng, clock, calendar, log, world });

    this.fastForward = new FastForward(clock, world);
    this.selection = new Selection();
    this.settings = new DisplaySettings();
    this.camera = new Camera(world.width, world.height);
    this.renderer = new Renderer(canvas, world, this.camera, this.selection, this.settings, prepared);
    this.camera.fitWorld();
    this.camera.zoom = Math.min(this.camera.width, this.camera.height) / START_VIEW_METERS;
    this.camera.centerOn(start);

    this.sidebar = new Sidebar(sidebar, this);
    this.characterWindow = new CharacterWindow(canvas.parentElement, world, this.selection);
    this.plantWindow = new PlantWindow(canvas.parentElement, world, this.selection);
    this.homeWindow = new HomeWindow(canvas.parentElement, world, this.selection);
    this.groupWindow = new GroupWindow(canvas.parentElement, world, this.selection);
    this.animalWindow = new AnimalWindow(canvas.parentElement, world, this.selection);
    this.productionWindow = new ProductionWindow(canvas.parentElement);
    this.devPanel = new DevPanel(canvas.parentElement, [new WeatherDevSection(world.weather, this.camera)]);
    this.settingsWindow = new SettingsWindow(canvas.parentElement, this.settings);
    this.fpsMeter = new FpsMeter(canvas.parentElement, this.settings);
    this.overlayLegend = new OverlayLegend(canvas.parentElement, this.renderer.maps);
    this.weatherMapControl = new WeatherMapControl(this.productionWindow.toolbar, this.settings);
    this.weatherProbe = new WeatherProbe(canvas.parentElement, canvas, this.camera, world, this.settings);
    this.input = new InputController({ canvas, camera: this.camera, world, selection: this.selection, game: this });

    this.accumulator = 0;
    this.lastFrame = null;
    this.lastUiRefresh = 0;
    window.addEventListener('resize', () => this.renderer.resize());
  }

  // ---------- Zaman kontrolü ----------

  togglePause() {
    this.clock.paused = !this.clock.paused;
  }

  setSpeedIndex(index) {
    if (index < 0 || index >= SIM.SPEEDS.length) return;
    this.clock.timeScale = SIM.SPEEDS[index].scale;
    this.clock.paused = false;
  }

  /** Simülasyonu `days` gün ileri sarar (sürerken basılırsa eklenir). */
  skipDays(days) {
    this.fastForward.start(days);
  }

  cancelSkip() {
    this.fastForward.cancel();
  }

  /**
   * Yüksek hızlarda adım büyür ki saniye başına adım sayısı makul kalsın; gerçek zamanda adım
   * kare boyuna iner ki canlılar sıçramadan yürüsün.
   */
  get stepSize() {
    const rate = this.clock.timeScale * SIM.REAL_TO_SIM; // gerçek saniye başına oyun saniyesi
    return clamp(rate / SIM.STEPS_PER_SECOND, Math.min(SIM.MIN_STEP, rate / SIM.SMOOTH_FRAMES), SIM.MAX_STEP);
  }

  // ---------- Nüfus ----------

  /** Dünyaya yeni bir karakter ekler; çevresi hemen etkinleşir. */
  addPerson(details) {
    const person = this.world.arrive(details);
    this.world.activeTimer = 0;
    return person;
  }

  // ---------- Döngü ----------

  start() {
    requestAnimationFrame((t) => this.#frame(t));
  }

  #frame(timestamp) {
    const realDt = this.lastFrame === null ? 0 : Math.min(0.1, (timestamp - this.lastFrame) / 1000);
    this.lastFrame = timestamp;
    this.fpsMeter.tick(timestamp);

    this.#simulate(realDt);
    this.#followSelection();
    this.renderer.render();

    if (timestamp - this.lastUiRefresh > UI_REFRESH_MS) {
      this.lastUiRefresh = timestamp;
      this.sidebar.update();
      this.characterWindow.update();
      this.plantWindow.update();
      this.homeWindow.update();
      this.groupWindow.update();
      this.animalWindow.update();
      this.devPanel.update();
      this.overlayLegend.update();
      this.weatherProbe.update();
    }
    requestAnimationFrame((t) => this.#frame(t));
  }

  #simulate(realDt) {
    if (this.fastForward.step()) return; // ileri sarılırken normal akış bekler
    if (this.clock.paused) return;
    const step = this.stepSize;
    this.accumulator += realDt * SIM.REAL_TO_SIM * this.clock.timeScale;
    const deadline = performance.now() + SIM.FRAME_BUDGET_MS;
    let steps = 0;
    while (this.accumulator >= step && steps < SIM.MAX_STEPS_PER_FRAME && performance.now() < deadline) {
      this.clock.advance(step);
      this.world.update(step);
      this.accumulator -= step;
      steps++;
    }
    if (this.accumulator >= step) this.accumulator = 0; // yetişemiyorsak birikmeyi at
  }

  #followSelection() {
    const person = this.selection.person;
    if (this.selection.follow && person?.alive) this.camera.centerOn(person.position);
  }
}
