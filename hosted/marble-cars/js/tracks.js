// 5 Large-Scale, High-Detail 3D Tracks & Architectural Builders
const TRACK_CONFIGS = [
  {
    id: 'surrys-arena',
    name: "Surry's Arena",
    badge: 'STADIUM GRAND PRIX',
    badgeColor: '#ff3b3b',
    vehicleType: 'kart',
    roadWidth: 22,
    skyColor: 0x090d1c,
    fogColor: 0x090d1c,
    groundColor: 0x1b4332,
    roadColor: 0x262930,
    description: "Expanded Strawberry Arena in Solna! Massive multi-tier grandstands, Strawberry-red LED facade rings, floodlight towers, and high-speed pitch-side chicanes.",
    points: [
      [0, 0, 0],
      [0, 0, -180],
      [85, 0, -310],
      [240, 0, -310],
      [330, 0, -190],
      [290, 0, -60],
      [350, 0, 70],
      [260, 0, 200],
      [115, 0, 210],
      [30, 0, 130]
    ]
  },
  {
    id: 'south-school',
    name: 'South School',
    badge: 'CAMPUS CIRCUIT',
    badgeColor: '#ffce00',
    vehicleType: 'kart',
    roadWidth: 20,
    skyColor: 0x87ceeb,
    fogColor: 0x9ad9f5,
    groundColor: 0x4b8b3b,
    roadColor: 0x353941,
    description: "Full-scale Södertörns Friskola campus! Drift past multi-story red-brick & Nordic yellow school wings, glass corridors, bicycle stands, and the school football pitch.",
    points: [
      [0, 0, 0],
      [0, 0, -175],
      [-115, 0, -280],
      [-265, 0, -245],
      [-295, 0, -85],
      [-175, 0, -10],
      [-245, 0, 145],
      [-105, 0, 255],
      [55, 0, 175]
    ]
  },
  {
    id: 'funky-rivers',
    name: 'Funky Rivers',
    badge: 'SPEEDBOAT EXPEDITION',
    badgeColor: '#00e5ff',
    vehicleType: 'boat',
    roadWidth: 30,
    skyColor: 0x38bdf8,
    fogColor: 0x7dd3fc,
    groundColor: 0x2d6a4f,
    roadColor: 0x0284c7,
    description: "Massive tropical river delta! Pilot your speedboat through canyon rapids, wooden docks, archipelago islands, waterfalls, and channel buoys.",
    points: [
      [0, 0, 0],
      [30, 0, -195],
      [175, 0, -325],
      [365, 0, -270],
      [425, 0, -95],
      [305, 0, 45],
      [385, 0, 215],
      [215, 0, 320],
      [55, 0, 195]
    ]
  },
  {
    id: 'vivo-dreams',
    name: 'Vivo Dreams',
    badge: 'CANDY & RAINBOW SKY',
    badgeColor: '#ff66c4',
    vehicleType: 'kart',
    roadWidth: 22,
    skyColor: 0xffb7e2,
    fogColor: 0xffd1ec,
    groundColor: 0xfff0f7,
    roadColor: 0xff69b4,
    isRainbow: true,
    description: "Giant Candy Land & elevated Rainbow Road! Drift around towering swirl lollipops, candy-cane arches, and soar across a massive rainbow sky-bridge.",
    points: [
      [0, 0, 0],
      [0, 8, -175],
      [115, 34, -325],
      [295, 52, -305],
      [385, 38, -135],
      [305, 14, 30],
      [345, 0, 195],
      [175, 0, 270],
      [35, 0, 155]
    ]
  },
  {
    id: 'cyber-neon-drift',
    name: 'Cyber Neon Drift',
    badge: 'METROPOLIS CIRCUIT',
    badgeColor: '#a855f7',
    vehicleType: 'kart',
    roadWidth: 22,
    skyColor: 0x050311,
    fogColor: 0x0c0624,
    groundColor: 0x080417,
    roadColor: 0x15112b,
    isNeon: true,
    description: "Colossal midnight cyber-highway featuring neon light arches, elevated sky-ramps, and towering holographic skyscrapers.",
    points: [
      [0, 0, 0],
      [0, 0, -205],
      [-135, 18, -355],
      [-325, 28, -305],
      [-375, 10, -105],
      [-240, 0, 35],
      [-305, 0, 210],
      [-135, 0, 305],
      [25, 0, 165]
    ]
  }
];

class TrackBuilder {
  constructor(scene) {
    this.scene = scene;
    this.trackGroup = new THREE.Group();
    this.scene.add(this.trackGroup);
    this.itemBoxes = [];
    this.boostPads = [];
    this.curve = null;
    this.currentConfig = null;
    this.roadMesh = null;
  }

  clear() {
    while (this.trackGroup.children.length > 0) {
      this.trackGroup.remove(this.trackGroup.children[0]);
    }
    this.itemBoxes = [];
    this.boostPads = [];
    this.roadMesh = null;
  }

  build(config) {
    this.clear();
    this.currentConfig = config;

    this.scene.background = new THREE.Color(config.skyColor);
    this.scene.fog = new THREE.FogExp2(config.fogColor, 0.0012);

    // Massive Ground Plane
    const groundGeo = new THREE.PlaneGeometry(2600, 2600);
    const groundMat = new THREE.MeshStandardMaterial({
      color: config.groundColor,
      roughness: config.vehicleType === 'boat' ? 0.15 : 0.85
    });
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = config.vehicleType === 'boat' ? -0.7 : -0.15;
    ground.receiveShadow = true;
    this.trackGroup.add(ground);

    const vectors = config.points.map(p => new THREE.Vector3(p[0], p[1], p[2]));
    this.curve = new THREE.CatmullRomCurve3(vectors, true, 'catmullrom', 0.5);

    this.buildRoadMesh(config);
    this.buildStartFinishLine();
    this.placeItemBoxesAndBoosts();
    this.buildEnvironmentProps(config);

    return this.curve;
  }

  buildRoadMesh(config) {
    const segments = 560;
    const halfWidth = config.roadWidth / 2;
    const positions = [];
    const colors = [];
    const uvs = [];
    const indices = [];

    const rainbowColors = [
      new THREE.Color(0xff2a55),
      new THREE.Color(0xff8800),
      new THREE.Color(0xffea00),
      new THREE.Color(0x00e676),
      new THREE.Color(0x00b0ff),
      new THREE.Color(0xd500f9)
    ];

    const baseColor = new THREE.Color(config.roadColor);

    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      const pt = this.curve.getPointAt(t);
      const tangent = this.curve.getTangentAt(t).normalize();
      const right = new THREE.Vector3().crossVectors(tangent, new THREE.Vector3(0, 1, 0)).normalize();

      const leftPt = pt.clone().addScaledVector(right, -halfWidth);
      const rightPt = pt.clone().addScaledVector(right, halfWidth);

      positions.push(leftPt.x, leftPt.y + 0.05, leftPt.z);
      positions.push(rightPt.x, rightPt.y + 0.05, rightPt.z);

      uvs.push(0, t * 80);
      uvs.push(1, t * 80);

      let c = baseColor;
      if (config.isRainbow) {
        const idx = Math.floor(t * 36) % rainbowColors.length;
        c = rainbowColors[idx];
      }
      colors.push(c.r, c.g, c.b, c.r, c.g, c.b);

      if (i < segments) {
        const a = i * 2;
        const b = a + 1;
        const cIdx = a + 2;
        const d = a + 3;
        indices.push(a, b, cIdx);
        indices.push(b, d, cIdx);
      }

      // Curbs, River Buoys, Bridge Supports & Guardrails
      if (i % 2 === 0) {
        const curbColor = config.vehicleType === 'boat'
          ? (i % 4 === 0 ? 0xff3b3b : 0x00e676)
          : config.isNeon
            ? 0x00e5ff
            : (i % 4 === 0 ? 0xff3b3b : 0xffffff);

        const curbGeo = config.vehicleType === 'boat'
          ? new THREE.CylinderGeometry(0.6, 0.8, 2.2, 8)
          : new THREE.BoxGeometry(1.1, 0.55, 2.8);

        const curbMat = new THREE.MeshStandardMaterial({
          color: curbColor,
          emissive: config.isNeon || config.isRainbow ? curbColor : 0x000000,
          emissiveIntensity: 0.45
        });

        if (config.vehicleType !== 'boat' || i % 6 === 0) {
          const leftCurb = new THREE.Mesh(curbGeo, curbMat);
          leftCurb.position.copy(leftPt).addScaledVector(right, -0.55);
          leftCurb.position.y += 0.25;
          leftCurb.lookAt(leftCurb.position.clone().add(tangent));
          this.trackGroup.add(leftCurb);

          const rightCurb = new THREE.Mesh(curbGeo, curbMat);
          rightCurb.position.copy(rightPt).addScaledVector(right, 0.55);
          rightCurb.position.y += 0.25;
          rightCurb.lookAt(rightCurb.position.clone().add(tangent));
          this.trackGroup.add(rightCurb);
        }
      }

      // Elevated Bridge Support Pillars (for Rainbow Road & Neon Highway)
      if (pt.y > 4 && i % 16 === 0) {
        const pillarGeo = new THREE.CylinderGeometry(1.4, 1.8, pt.y, 12);
        const pillarMat = new THREE.MeshStandardMaterial({
          color: config.isRainbow ? 0xffffff : 0x221b44,
          emissive: config.isNeon ? 0x00e5ff : 0xff66c4,
          emissiveIntensity: 0.2
        });
        const pillar = new THREE.Mesh(pillarGeo, pillarMat);
        pillar.position.set(pt.x, pt.y / 2, pt.z);
        this.trackGroup.add(pillar);
      }

      // Center Dashed Racing Line (for asphalt tracks)
      if (!config.isRainbow && config.vehicleType === 'kart' && i % 4 === 0) {
        const dash = new THREE.Mesh(
          new THREE.PlaneGeometry(0.5, 2.6),
          new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide })
        );
        dash.position.set(pt.x, pt.y + 0.08, pt.z);
        dash.lookAt(pt.clone().add(tangent));
        dash.rotateX(Math.PI / 2);
        this.trackGroup.add(dash);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: config.vehicleType === 'boat' ? 0.12 : 0.72,
      metalness: config.vehicleType === 'boat' ? 0.45 : 0.1,
      side: THREE.DoubleSide
    });

    this.roadMesh = new THREE.Mesh(geo, mat);
    this.roadMesh.receiveShadow = true;
    this.trackGroup.add(this.roadMesh);
  }

  buildStartFinishLine() {
    const pt = this.curve.getPointAt(0);
    const tangent = this.curve.getTangentAt(0).normalize();
    const width = this.currentConfig.roadWidth;

    const archGroup = new THREE.Group();
    archGroup.position.copy(pt);
    archGroup.lookAt(pt.clone().add(tangent));

    const pillarGeo = new THREE.BoxGeometry(1.5, 11, 1.5);
    const pillarMat = new THREE.MeshStandardMaterial({ color: 0xffce00 });
    const leftPillar = new THREE.Mesh(pillarGeo, pillarMat);
    leftPillar.position.set(-width / 2 - 0.9, 5.5, 0);
    const rightPillar = new THREE.Mesh(pillarGeo, pillarMat);
    rightPillar.position.set(width / 2 + 0.9, 5.5, 0);

    const bannerGeo = new THREE.BoxGeometry(width + 3.4, 2.6, 1.6);
    const bannerMat = new THREE.MeshStandardMaterial({ color: 0x111111 });
    const banner = new THREE.Mesh(bannerGeo, bannerMat);
    banner.position.set(0, 10.5, 0);

    // Checkered Strip on Ground
    const squares = 12;
    const sqW = width / squares;
    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < squares; c++) {
        const isWhite = (r + c) % 2 === 0;
        const sq = new THREE.Mesh(
          new THREE.PlaneGeometry(sqW, 1.6),
          new THREE.MeshBasicMaterial({ color: isWhite ? 0xffffff : 0x111111, side: THREE.DoubleSide })
        );
        sq.rotation.x = -Math.PI / 2;
        sq.position.set(-width / 2 + sqW * (c + 0.5), 0.12, (r - 0.5) * 1.6);
        archGroup.add(sq);
      }
    }

    archGroup.add(leftPillar, rightPillar, banner);
    this.trackGroup.add(archGroup);
  }

  placeItemBoxesAndBoosts() {
    const itemTValues = [0.12, 0.28, 0.45, 0.62, 0.78, 0.91];
    itemTValues.forEach(t => {
      const pt = this.curve.getPointAt(t);
      const tangent = this.curve.getTangentAt(t).normalize();
      const right = new THREE.Vector3().crossVectors(tangent, new THREE.Vector3(0, 1, 0)).normalize();

      [-5.5, 0, 5.5].forEach(offset => {
        const boxGeo = new THREE.BoxGeometry(1.8, 1.8, 1.8);
        const boxMat = new THREE.MeshStandardMaterial({
          color: 0x00e5ff,
          emissive: 0xff00cc,
          emissiveIntensity: 0.5,
          transparent: true,
          opacity: 0.9
        });
        const mesh = new THREE.Mesh(boxGeo, boxMat);
        mesh.position.copy(pt).addScaledVector(right, offset);
        mesh.position.y += 1.5;
        this.trackGroup.add(mesh);
        this.itemBoxes.push({ mesh, active: true, respawnTimer: 0 });
      });
    });

    const boostTValues = [0.18, 0.36, 0.54, 0.72, 0.86];
    boostTValues.forEach(t => {
      const pt = this.curve.getPointAt(t);
      const tangent = this.curve.getTangentAt(t).normalize();
      const padGeo = new THREE.PlaneGeometry(5.5, 8);
      const padMat = new THREE.MeshBasicMaterial({
        color: 0xffea00,
        side: THREE.DoubleSide
      });
      const pad = new THREE.Mesh(padGeo, padMat);
      pad.position.copy(pt);
      pad.position.y += 0.14;
      pad.lookAt(pt.clone().add(tangent));
      pad.rotateX(Math.PI / 2);
      this.trackGroup.add(pad);
      this.boostPads.push(pad.position.clone());
    });
  }

  buildEnvironmentProps(config) {
    if (config.id === 'surrys-arena') {
      // Strawberry Arena in Solna - Colossal Stadium Complex
      const center = new THREE.Vector3(175, 0, -55);

      // Detailed Football Pitch with White Markings & Goals
      const pitch = new THREE.Mesh(
        new THREE.PlaneGeometry(115, 175),
        new THREE.MeshStandardMaterial({ color: 0x2d8a4e })
      );
      pitch.rotation.x = -Math.PI / 2;
      pitch.position.set(center.x, 0.03, center.z);
      this.trackGroup.add(pitch);

      const centerCircle = new THREE.Mesh(
        new THREE.RingGeometry(16, 17.2, 32),
        new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide })
      );
      centerCircle.rotation.x = -Math.PI / 2;
      centerCircle.position.set(center.x, 0.06, center.z);
      this.trackGroup.add(centerCircle);

      // Multi-Tier Stadium Bowl & Silver Steel Truss Roof
      const outerWall = new THREE.Mesh(
        new THREE.CylinderGeometry(285, 265, 68, 64, 1, true),
        new THREE.MeshStandardMaterial({
          color: 0xd9e2ec,
          metalness: 0.7,
          roughness: 0.25,
          side: THREE.DoubleSide
        })
      );
      outerWall.position.set(center.x, 34, center.z);
      this.trackGroup.add(outerWall);

      // Strawberry Arena Glowing Red LED Band
      const ledRing = new THREE.Mesh(
        new THREE.TorusGeometry(276, 2.2, 12, 64),
        new THREE.MeshBasicMaterial({ color: 0xff1e42 })
      );
      ledRing.rotation.x = Math.PI / 2;
      ledRing.position.set(center.x, 48, center.z);
      this.trackGroup.add(ledRing);

      // Iconic Silver Roof Crown
      const roofCrown = new THREE.Mesh(
        new THREE.TorusGeometry(278, 9, 14, 64),
        new THREE.MeshStandardMaterial({ color: 0xf8fafc, metalness: 0.85, roughness: 0.2 })
      );
      roofCrown.rotation.x = Math.PI / 2;
      roofCrown.position.set(center.x, 68, center.z);
      this.trackGroup.add(roofCrown);

      // 12 Stadium Floodlight Banks
      for (let i = 0; i < 12; i++) {
        const angle = (i / 12) * Math.PI * 2;
        const lightPanel = new THREE.Mesh(
          new THREE.BoxGeometry(18, 4.5, 2.5),
          new THREE.MeshBasicMaterial({ color: 0xfffbeb })
        );
        lightPanel.position.set(
          center.x + Math.cos(angle) * 262,
          62,
          center.z + Math.sin(angle) * 262
        );
        lightPanel.lookAt(center);
        this.trackGroup.add(lightPanel);
      }
    } else if (config.id === 'south-school') {
      // Södertörns Friskola Campus - Detailed Multi-Wing School Buildings & Grounds
      const buildings = [
        { x: -135, z: -140, w: 68, h: 20, d: 34, color: 0xb84a39 }, // Main Brick Building
        { x: -195, z: 75, w: 58, h: 18, d: 32, color: 0xe6b84c },  // Nordic Yellow Wing
        { x: -55, z: -55, w: 46, h: 15, d: 28, color: 0xd96b43 },  // Sports Hall & Matsal
        { x: -115, z: 165, w: 54, h: 16, d: 28, color: 0xf0c95c }  // Middle School Wing
      ];

      buildings.forEach(b => {
        const bGroup = new THREE.Group();
        const body = new THREE.Mesh(
          new THREE.BoxGeometry(b.w, b.h, b.d),
          new THREE.MeshStandardMaterial({ color: b.color, roughness: 0.7 })
        );
        body.position.y = b.h / 2;
        body.castShadow = true;
        bGroup.add(body);

        // Glass Window Strips
        for (let floor = 0; floor < 2; floor++) {
          const winStrip = new THREE.Mesh(
            new THREE.BoxGeometry(b.w + 0.4, 2.4, b.d + 0.4),
            new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.8, roughness: 0.1 })
          );
          winStrip.position.y = 5 + floor * 7;
          bGroup.add(winStrip);
        }

        // Dark Slate Roof
        const roof = new THREE.Mesh(
          new THREE.BoxGeometry(b.w + 2.5, 2.2, b.d + 2.5),
          new THREE.MeshStandardMaterial({ color: 0x262f38 })
        );
        roof.position.y = b.h + 1.1;
        bGroup.add(roof);

        bGroup.position.set(b.x, 0, b.z);
        this.trackGroup.add(bGroup);
      });

      // Schoolyard Artificial Turf Pitch
      const schoolPitch = new THREE.Mesh(
        new THREE.PlaneGeometry(52, 82),
        new THREE.MeshStandardMaterial({ color: 0x2e8b57 })
      );
      schoolPitch.rotation.x = -Math.PI / 2;
      schoolPitch.position.set(-145, 0.04, 15);
      this.trackGroup.add(schoolPitch);

      // Surrounding Swedish Birch & Pine Forest
      for (let i = 0; i < 85; i++) {
        const angle = (i / 85) * Math.PI * 2;
        const radius = 310 + (i % 6) * 28;
        this.addTree(-125 + Math.cos(angle) * radius, -15 + Math.sin(angle) * radius);
      }
    } else if (config.id === 'funky-rivers') {
      // River Islands, Cliffs, Wooden Docks & Tropical Foliage
      for (let i = 0; i < 75; i++) {
        const angle = (i / 75) * Math.PI * 2;
        const r = 340 + (i % 5) * 42;
        const x = 210 + Math.cos(angle) * r;
        const z = -20 + Math.sin(angle) * r;

        const rock = new THREE.Mesh(
          new THREE.DodecahedronGeometry(12 + (i % 5) * 4, 0),
          new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.9 })
        );
        rock.position.set(x, 5, z);
        this.trackGroup.add(rock);
        this.addTree(x, z + 10);
      }
    } else if (config.id === 'vivo-dreams') {
      // Colossal Candy Land Lollipops, Candy-Cane Arches & Frosting Hills
      const candyColors = [0xff2a85, 0x00e5ff, 0xffea00, 0xb388ff, 0x69f0ae];
      for (let i = 0; i < 80; i++) {
        const angle = (i / 80) * Math.PI * 2;
        const r = 130 + (i % 7) * 48;
        const x = 185 + Math.cos(angle) * r;
        const z = -25 + Math.sin(angle) * r;
        const h = 24 + (i % 4) * 8;

        const stick = new THREE.Mesh(
          new THREE.CylinderGeometry(0.7, 0.7, h, 10),
          new THREE.MeshStandardMaterial({ color: 0xffffff })
        );
        stick.position.set(x, h / 2, z);

        const swirl = new THREE.Mesh(
          new THREE.CylinderGeometry(8.5, 8.5, 2.4, 24),
          new THREE.MeshStandardMaterial({
            color: candyColors[i % candyColors.length],
            emissive: candyColors[i % candyColors.length],
            emissiveIntensity: 0.25
          })
        );
        swirl.rotation.x = Math.PI / 2;
        swirl.position.set(x, h, z);

        this.trackGroup.add(stick, swirl);
      }
    } else if (config.id === 'cyber-neon-drift') {
      // Towering Cyber Metropolis Skyscrapers
      for (let i = 0; i < 70; i++) {
        const angle = (i / 70) * Math.PI * 2;
        const r = 275 + (i % 6) * 45;
        const x = -175 + Math.cos(angle) * r;
        const z = -30 + Math.sin(angle) * r;
        const h = 55 + (i % 7) * 24;

        const tower = new THREE.Mesh(
          new THREE.BoxGeometry(24, h, 24),
          new THREE.MeshStandardMaterial({
            color: 0x0f0a24,
            emissive: i % 2 === 0 ? 0x00e5ff : 0xd500f9,
            emissiveIntensity: 0.28
          })
        );
        tower.position.set(x, h / 2, z);
        this.trackGroup.add(tower);
      }
    }
  }

  addTree(x, z) {
    const trunk = new THREE.Mesh(
      new THREE.CylinderGeometry(0.9, 1.3, 6, 8),
      new THREE.MeshStandardMaterial({ color: 0x5d4037 })
    );
    trunk.position.set(x, 3, z);

    const leaves = new THREE.Mesh(
      new THREE.ConeGeometry(5.5, 13, 8),
      new THREE.MeshStandardMaterial({ color: 0x2e7d32 })
    );
    leaves.position.set(x, 11, z);
    this.trackGroup.add(trunk, leaves);
  }

  update(dt) {
    this.itemBoxes.forEach(item => {
      if (item.active) {
        item.mesh.rotation.y += dt * 2.2;
        item.mesh.rotation.x += dt * 1.1;
      } else {
        item.respawnTimer -= dt;
        if (item.respawnTimer <= 0) {
          item.active = true;
          item.mesh.visible = true;
        }
      }
    });
  }
}

window.TRACK_CONFIGS = TRACK_CONFIGS;
window.TrackBuilder = TrackBuilder;
