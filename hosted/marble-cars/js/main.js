// Main Game Loop, Three.js Renderer, Dynamic FOV & HUD
const TOTAL_LAPS = 3;
const ITEMS_POOL = ['TURBO MUSHROOM', 'HOMING SHELL', 'BANANA PEEL'];

class Game {
  constructor() {
    this.container = document.getElementById('game-container');
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(65, window.innerWidth / window.innerHeight, 0.1, 2200);

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.container.appendChild(this.renderer.domElement);

    this.setupLights();

    this.trackBuilder = new TrackBuilder(this.scene);
    this.curve = null;
    this.currentTrack = null;
    this.racers = [];
    this.player = null;
    this.hazards = [];
    this.hazardMeshes = [];

    this.state = 'MENU';
    this.raceStartTime = 0;
    this.lastTime = performance.now();

    this.input = {
      forward: false,
      backward: false,
      left: false,
      right: false,
      drift: false,
      useItem: false
    };

    this.buildTrackMenu();
    this.bindEvents();
    this.animate(this.lastTime);
  }

  setupLights() {
    const ambient = new THREE.AmbientLight(0xffffff, 0.68);
    this.scene.add(ambient);

    const sun = new THREE.DirectionalLight(0xffffff, 0.95);
    sun.position.set(180, 320, 150);
    sun.castShadow = true;
    sun.shadow.mapSize.width = 2048;
    sun.shadow.mapSize.height = 2048;
    this.scene.add(sun);
  }

  buildTrackMenu() {
    const grid = document.getElementById('track-grid');
    grid.innerHTML = '';

    TRACK_CONFIGS.forEach(track => {
      const card = document.createElement('div');
      card.className = 'track-card';
      card.innerHTML = `
        <div>
          <span class="track-badge" style="background:${track.badgeColor}; color:#111;">
            ${track.badge}
          </span>
          <h3>${track.name}</h3>
          <p>${track.description}</p>
        </div>
        <button class="play-btn">RACE HERE</button>
      `;
      card.addEventListener('click', () => {
        window.soundEngine.init();
        this.startRace(track);
      });
      grid.appendChild(card);
    });
  }

  startRace(trackConfig) {
    this.currentTrack = trackConfig;
    this.curve = this.trackBuilder.build(trackConfig);

    this.racers.forEach(r => this.scene.remove(r.mesh));
    this.hazardMeshes.forEach(m => this.scene.remove(m));
    this.racers = [];
    this.hazards = [];
    this.hazardMeshes = [];

    const roster = [
      { name: 'YOU', color: 0xff2a2a, isPlayer: true, offset: -4.2, aiFactor: 1.0 },
      { name: 'LUIGI-X', color: 0x00e676, isPlayer: false, offset: 4.2, aiFactor: 0.94 },
      { name: 'PEACH-STAR', color: 0xff66c4, isPlayer: false, offset: -4.2, aiFactor: 0.90 },
      { name: 'BOWSER-GT', color: 0xff9100, isPlayer: false, offset: 4.2, aiFactor: 0.96 }
    ];

    roster.forEach((entry, idx) => {
      const racer = new Racer({
        name: entry.name,
        color: entry.color,
        isPlayer: entry.isPlayer,
        vehicleType: trackConfig.vehicleType,
        laneOffset: entry.offset,
        aiSpeedFactor: entry.aiFactor
      });
      const startT = (0.992 - idx * 0.006 + 1) % 1;
      racer.resetOnTrack(this.curve, startT, entry.offset);
      this.scene.add(racer.mesh);
      this.racers.push(racer);
      if (entry.isPlayer) this.player = racer;
    });

    document.getElementById('main-menu').classList.add('hidden');
    document.getElementById('finish-screen').classList.add('hidden');
    document.getElementById('hud').classList.remove('hidden');

    this.runCountdown();
  }

  runCountdown() {
    this.state = 'COUNTDOWN';
    const banner = document.getElementById('center-banner');
    banner.classList.remove('hidden');

    let count = 3;
    banner.textContent = count;
    window.soundEngine.playCountdown(false);

    const timer = setInterval(() => {
      count--;
      if (count > 0) {
        banner.textContent = count;
        window.soundEngine.playCountdown(false);
      } else if (count === 0) {
        banner.textContent = 'GO!';
        window.soundEngine.playCountdown(true);
        this.state = 'RACING';
        this.raceStartTime = performance.now();
      } else {
        banner.classList.add('hidden');
        clearInterval(timer);
      }
    }, 900);
  }

  checkCollisions() {
    this.racers.forEach(racer => {
      this.trackBuilder.itemBoxes.forEach(box => {
        if (box.active && racer.position.distanceTo(box.mesh.position) < 2.8) {
          box.active = false;
          box.mesh.visible = false;
          box.respawnTimer = 4.0;
          if (!racer.heldItem) {
            racer.heldItem = ITEMS_POOL[Math.floor(Math.random() * ITEMS_POOL.length)];
            if (racer.isPlayer) window.soundEngine.playItemPickup();
          }
        }
      });

      this.trackBuilder.boostPads.forEach(padPos => {
        if (racer.position.distanceTo(padPos) < 4.2) {
          racer.boostTimer = 1.3;
          racer.isSuperBoost = false;
          if (racer.isPlayer) window.soundEngine.playBoost(false);
        }
      });

      for (let i = this.hazards.length - 1; i >= 0; i--) {
        if (racer.position.distanceTo(this.hazards[i]) < 2.3) {
          racer.spinTimer = 1.2;
          this.hazards.splice(i, 1);
          this.scene.remove(this.hazardMeshes[i]);
          this.hazardMeshes.splice(i, 1);
          if (racer.isPlayer) window.soundEngine.playHit();
        }
      }
    });

    while (this.hazardMeshes.length < this.hazards.length) {
      const pos = this.hazards[this.hazardMeshes.length];
      const cone = new THREE.Mesh(
        new THREE.ConeGeometry(0.65, 1.2, 10),
        new THREE.MeshStandardMaterial({ color: 0xffea00 })
      );
      cone.position.copy(pos);
      this.scene.add(cone);
      this.hazardMeshes.push(cone);
    }
  }

  updateHUD() {
    if (!this.player) return;

    const sorted = [...this.racers].sort((a, b) => b.totalProgress - a.totalProgress);
    const rank = sorted.indexOf(this.player) + 1;
    const suffixes = ['st', 'nd', 'rd', 'th'];

    document.getElementById('hud-pos').textContent = `${rank}${suffixes[rank - 1] || 'th'}`;
    document.getElementById('hud-lap').textContent = `${Math.min(this.player.lap, TOTAL_LAPS)} / ${TOTAL_LAPS}`;
    document.getElementById('hud-item').textContent = this.player.heldItem || 'NONE';
    document.getElementById('hud-speed').textContent = Math.round(Math.abs(this.player.speed) * 3.1);

    // 2-Stage Drift Meter Bar (Blue -> Orange/Gold)
    const meter = document.getElementById('drift-meter');
    const driftLabel = document.getElementById('drift-label');
    meter.style.width = `${this.player.driftCharge * 100}%`;

    if (this.player.driftCharge >= 0.85) {
      meter.style.backgroundColor = '#ff6d00';
      driftLabel.textContent = 'SUPER MINI-TURBO READY!';
      driftLabel.style.color = '#ff9100';
    } else if (this.player.driftCharge >= 0.4) {
      meter.style.backgroundColor = '#00e5ff';
      driftLabel.textContent = 'MINI-TURBO READY!';
      driftLabel.style.color = '#00e5ff';
    } else {
      meter.style.backgroundColor = '#64748b';
      driftLabel.textContent = 'DRIFT BOOST (SHIFT + TURN)';
      driftLabel.style.color = '#9aa7c7';
    }

    this.racers.forEach(r => {
      if (!r.finished && r.lap > TOTAL_LAPS) {
        r.finished = true;
        r.finishTime = ((performance.now() - this.raceStartTime) / 1000).toFixed(2);
        if (r.isPlayer && this.state === 'RACING') {
          this.showFinishScreen(sorted);
        }
      }
    });
  }

  showFinishScreen(sortedRacers) {
    this.state = 'FINISHED';
    window.soundEngine.updateEngine(0, false, false, false, 0);

    const playerRank = sortedRacers.indexOf(this.player) + 1;
    const suffixes = ['st', 'nd', 'rd', 'th'];

    document.getElementById('finish-subtitle').textContent =
      `You finished ${playerRank}${suffixes[playerRank - 1] || 'th'} on ${this.currentTrack.name}!`;

    const list = document.getElementById('standings-list');
    list.innerHTML = '';
    sortedRacers.forEach((r, i) => {
      const row = document.createElement('div');
      row.className = 'standing-row';
      row.innerHTML = `
        <span>#${i + 1} ${r.name}</span>
        <span>${r.finished ? r.finishTime + 's' : 'Racing...'}</span>
      `;
      list.appendChild(row);
    });

    document.getElementById('finish-screen').classList.remove('hidden');
  }

  updateCamera(dt) {
    if (!this.player) return;

    // Dynamic FOV widens slightly during boosts for a sense of speed
    const targetFov = this.player.boostTimer > 0 ? 78 : 65;
    this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 6);
    this.camera.updateProjectionMatrix();

    const behindDist = 12.2;
    const heightOffset = 5.4;

    const targetCamPos = new THREE.Vector3(
      this.player.position.x - Math.sin(this.player.heading) * behindDist,
      this.player.position.y + heightOffset,
      this.player.position.z - Math.cos(this.player.heading) * behindDist
    );

    this.camera.position.lerp(targetCamPos, Math.min(1, dt * 8.5));
    const lookTarget = new THREE.Vector3(
      this.player.position.x + Math.sin(this.player.heading) * 11,
      this.player.position.y + 1.6,
      this.player.position.z + Math.cos(this.player.heading) * 11
    );
    this.camera.lookAt(lookTarget);
  }

  animate(now) {
    requestAnimationFrame(t => this.animate(t));
    const dt = Math.min(0.05, (now - this.lastTime) / 1000);
    this.lastTime = now;

    if (this.trackBuilder.currentConfig) {
      this.trackBuilder.update(dt);
    }

    if (this.state === 'RACING' || this.state === 'FINISHED') {
      this.racers.forEach(r => {
        r.update(dt, this.curve, this.currentTrack, this.input, this.racers, this.hazards);
      });
      this.checkCollisions();
      this.updateHUD();

      if (this.player && this.state === 'RACING') {
        const driftLevel = this.player.driftCharge >= 0.85 ? 2 : 1;
        window.soundEngine.updateEngine(
          this.player.speed / this.player.maxSpeed,
          this.currentTrack.vehicleType === 'boat',
          true,
          this.player.isDrifting,
          driftLevel
        );
      }
    }

    if (this.player) {
      this.updateCamera(dt);
    }

    this.renderer.render(this.scene, this.camera);
  }

  bindEvents() {
    window.addEventListener('resize', () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
    });

    window.addEventListener('keydown', e => {
      const k = e.key.toLowerCase();
      if (k === 'w' || e.key === 'ArrowUp') this.input.forward = true;
      if (k === 's' || e.key === 'ArrowDown') this.input.backward = true;
      if (k === 'a' || e.key === 'ArrowLeft') this.input.left = true;
      if (k === 'd' || e.key === 'ArrowRight') this.input.right = true;
      if (e.key === 'Shift') this.input.drift = true;
      if (k === 'e' || e.code === 'Space') this.input.useItem = true;
    });

    window.addEventListener('keyup', e => {
      const k = e.key.toLowerCase();
      if (k === 'w' || e.key === 'ArrowUp') this.input.forward = false;
      if (k === 's' || e.key === 'ArrowDown') this.input.backward = false;
      if (k === 'a' || e.key === 'ArrowLeft') this.input.left = false;
      if (k === 'd' || e.key === 'ArrowRight') this.input.right = false;
      if (e.key === 'Shift') this.input.drift = false;
    });

    document.getElementById('btn-restart').addEventListener('click', () => {
      this.startRace(this.currentTrack);
    });

    document.getElementById('btn-menu').addEventListener('click', () => {
      this.state = 'MENU';
      window.soundEngine.updateEngine(0, false, false, false, 0);
      document.getElementById('finish-screen').classList.add('hidden');
      document.getElementById('hud').classList.add('hidden');
      document.getElementById('main-menu').classList.remove('hidden');
    });
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new Game();
});
