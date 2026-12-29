// Realistic Kart & Speedboat Physics with Lateral Grip, Suspension Tilt & Shift-Key Drifting
class Racer {
  constructor(options) {
    this.name = options.name;
    this.color = options.color;
    this.isPlayer = options.isPlayer || false;
    this.vehicleType = options.vehicleType || 'kart';
    this.laneOffset = options.laneOffset || 0;
    this.aiSpeedFactor = options.aiSpeedFactor || 0.93;

    this.wheels = [];
    this.frontWheelPivots = [];
    this.chassisGroup = new THREE.Group();
    this.mesh = this.createVehicleMesh();

    // Physics State
    this.position = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.heading = 0;
    this.angularVelocity = 0;
    this.speed = 0;
    this.maxSpeed = 68;

    // Drifting State (Shift + Turn)
    this.isDrifting = false;
    this.driftDir = 0; // +1 left, -1 right
    this.driftCharge = 0; // 0 -> 1.0 (0.45 = Stage 1 Blue, 0.85 = Stage 2 Orange)
    this.hopOffset = 0;
    this.hopVel = 0;

    // Timers & Items
    this.boostTimer = 0;
    this.isSuperBoost = false;
    this.spinTimer = 0;
    this.heldItem = null;

    // Lap & Spline Progress
    this.lap = 1;
    this.splineT = 0;
    this.totalProgress = 0;
    this.finished = false;
    this.finishTime = 0;
  }

  createVehicleMesh() {
    const root = new THREE.Group();
    this.chassisGroup = new THREE.Group();
    root.add(this.chassisGroup);

    if (this.vehicleType === 'boat') {
      // Detailed 3D Speedboat Hull
      const hullMat = new THREE.MeshStandardMaterial({ color: this.color, roughness: 0.25, metalness: 0.2 });
      const hull = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.95, 4.8), hullMat);
      hull.position.y = 0.6;
      hull.castShadow = true;

      const bow = new THREE.Mesh(new THREE.ConeGeometry(1.25, 2.0, 4), hullMat);
      bow.rotation.x = Math.PI / 2;
      bow.rotation.y = Math.PI / 4;
      bow.position.set(0, 0.6, 3.2);

      const deckStripe = new THREE.Mesh(
        new THREE.BoxGeometry(1.1, 0.12, 4.2),
        new THREE.MeshStandardMaterial({ color: 0xffffff })
      );
      deckStripe.position.set(0, 1.1, 0.2);

      const windshield = new THREE.Mesh(
        new THREE.BoxGeometry(1.8, 0.6, 1.0),
        new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.9, roughness: 0.1 })
      );
      windshield.position.set(0, 1.25, 0.9);

      this.chassisGroup.add(hull, bow, deckStripe, windshield);
    } else {
      // Detailed 3D Racing Kart Chassis
      const bodyMat = new THREE.MeshStandardMaterial({ color: this.color, roughness: 0.3, metalness: 0.15 });
      const body = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.72, 3.8), bodyMat);
      body.position.y = 0.68;
      body.castShadow = true;

      const noseCone = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.52, 1.1), bodyMat);
      noseCone.position.set(0, 0.58, 2.1);

      const frontBumper = new THREE.Mesh(
        new THREE.BoxGeometry(2.4, 0.28, 0.35),
        new THREE.MeshStandardMaterial({ color: 0x1e293b })
      );
      frontBumper.position.set(0, 0.45, 2.65);

      const spoiler = new THREE.Mesh(
        new THREE.BoxGeometry(2.4, 0.22, 0.65),
        new THREE.MeshStandardMaterial({ color: 0x111111 })
      );
      spoiler.position.set(0, 1.45, -1.65);

      // Dual Exhaust Pipes
      const pipeGeo = new THREE.CylinderGeometry(0.16, 0.18, 0.7, 10);
      const pipeMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.85 });
      const pipeL = new THREE.Mesh(pipeGeo, pipeMat);
      pipeL.rotation.x = Math.PI / 2.4;
      pipeL.position.set(-0.55, 0.95, -2.0);
      const pipeR = pipeL.clone();
      pipeR.position.x = 0.55;

      this.chassisGroup.add(body, noseCone, frontBumper, spoiler, pipeL, pipeR);

      // 4 Wheels (Front wheels pivot when steering)
      const wheelGeo = new THREE.CylinderGeometry(0.52, 0.52, 0.46, 18);
      const wheelMat = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.8 });

      const wheelSpecs = [
        { x: -1.32, y: 0.52, z: 1.25, front: true },
        { x: 1.32, y: 0.52, z: 1.25, front: true },
        { x: -1.36, y: 0.56, z: -1.25, front: false },
        { x: 1.36, y: 0.56, z: -1.25, front: false }
      ];

      wheelSpecs.forEach(spec => {
        const pivot = new THREE.Group();
        pivot.position.set(spec.x, spec.y, spec.z);
        const w = new THREE.Mesh(wheelGeo, wheelMat);
        w.rotation.z = Math.PI / 2;
        pivot.add(w);
        root.add(pivot);
        this.wheels.push(w);
        if (spec.front) this.frontWheelPivots.push(pivot);
      });
    }

    // Driver Helmet & Visor
    const helmet = new THREE.Mesh(
      new THREE.SphereGeometry(0.56, 16, 16),
      new THREE.MeshStandardMaterial({ color: 0xffffff })
    );
    helmet.position.set(0, 1.48, -0.15);
    const visor = new THREE.Mesh(
      new THREE.BoxGeometry(0.78, 0.25, 0.42),
      new THREE.MeshStandardMaterial({ color: 0x00e5ff, metalness: 0.6 })
    );
    visor.position.set(0, 1.5, 0.32);

    this.chassisGroup.add(helmet, visor);
    return root;
  }

  resetOnTrack(curve, startT, offset) {
    const pt = curve.getPointAt(startT);
    const tangent = curve.getTangentAt(startT).normalize();
    const right = new THREE.Vector3().crossVectors(tangent, new THREE.Vector3(0, 1, 0)).normalize();

    this.position.copy(pt).addScaledVector(right, offset);
    this.velocity.set(0, 0, 0);
    this.heading = Math.atan2(tangent.x, tangent.z);
    this.angularVelocity = 0;
    this.speed = 0;
    this.isDrifting = false;
    this.driftDir = 0;
    this.driftCharge = 0;
    this.hopOffset = 0;
    this.hopVel = 0;
    this.boostTimer = 0;
    this.isSuperBoost = false;
    this.spinTimer = 0;
    this.heldItem = null;
    this.lap = 1;
    this.splineT = startT;
    this.totalProgress = startT - 1;
    this.finished = false;

    this.syncMesh(0, 0);
  }

  syncMesh(dt, steerInput) {
    this.mesh.position.copy(this.position);
    this.mesh.position.y += this.hopOffset;
    this.mesh.rotation.y = this.heading;

    // Visual drift yaw angle so kart visibly slides sideways into corners
    const visualSlipYaw = this.isDrifting ? this.driftDir * 0.28 : 0;
    this.chassisGroup.rotation.y += (visualSlipYaw - this.chassisGroup.rotation.y) * Math.min(1, dt * 12);

    // Body roll when turning / drifting
    const targetRoll = -(steerInput || 0) * 0.08 - (this.isDrifting ? this.driftDir * 0.09 : 0);
    this.chassisGroup.rotation.z += (targetRoll - this.chassisGroup.rotation.z) * Math.min(1, dt * 10);

    // Wheel spin & front steering
    this.wheels.forEach(w => {
      w.rotation.x += this.speed * dt * 1.4;
    });
    this.frontWheelPivots.forEach(p => {
      p.rotation.y = (steerInput || 0) * 0.42;
    });

    if (this.vehicleType === 'boat') {
      this.mesh.position.y += Math.sin(performance.now() * 0.006 + this.laneOffset) * 0.14;
    }
  }

  update(dt, curve, trackConfig, input, allRacers, hazards) {
    if (this.spinTimer > 0) {
      this.spinTimer -= dt;
      this.heading += dt * 13;
      this.velocity.multiplyScalar(0.92);
      this.position.addScaledVector(this.velocity, dt);
      this.speed = this.velocity.length();
      this.syncMesh(dt, 0);
      return;
    }

    if (this.boostTimer > 0) {
      this.boostTimer -= dt;
      if (this.boostTimer <= 0) this.isSuperBoost = false;
    }

    // Hop physics when starting a drift
    if (this.hopOffset > 0 || this.hopVel !== 0) {
      this.hopOffset += this.hopVel * dt;
      this.hopVel -= 28 * dt;
      if (this.hopOffset <= 0) {
        this.hopOffset = 0;
        this.hopVel = 0;
      }
    }

    const boostMult = this.boostTimer > 0 ? (this.isSuperBoost ? 1.48 : 1.32) : 1.0;
    const effectiveMax = this.maxSpeed * boostMult;
    let steerInput = 0;

    if (this.isPlayer && !this.finished) {
      steerInput = (input.left ? 1 : 0) - (input.right ? 1 : 0);
      this.updatePlayerPhysics(dt, input, steerInput, effectiveMax, allRacers, hazards);
    } else {
      this.updateAI(dt, curve, effectiveMax);
    }

    this.constrainToTrack(curve, trackConfig.roadWidth);
    this.syncMesh(dt, steerInput);
  }

  updatePlayerPhysics(dt, input, steerInput, effectiveMax, allRacers, hazards) {
    const forwardDir = new THREE.Vector3(Math.sin(this.heading), 0, Math.cos(this.heading));
    const rightDir = new THREE.Vector3(Math.cos(this.heading), 0, -Math.sin(this.heading));

    // Decompose current velocity into forward speed and lateral slip speed
    let forwardSpeed = this.velocity.dot(forwardDir);
    let lateralSpeed = this.velocity.dot(rightDir);

    // Engine Acceleration & Braking Curve
    const accelForce = forwardSpeed < 25 ? 46 : 34;
    const brakeForce = 56;
    const rollingDrag = 0.985;

    if (input.forward) {
      forwardSpeed += accelForce * dt;
    } else if (input.backward) {
      forwardSpeed -= brakeForce * dt;
    } else {
      forwardSpeed *= Math.pow(rollingDrag, dt * 60);
    }

    if (this.boostTimer > 0) {
      forwardSpeed = Math.max(forwardSpeed, effectiveMax * 0.94);
    }
    forwardSpeed = Math.max(-22, Math.min(effectiveMax, forwardSpeed));

    // Initiate Drift: Must be holding SHIFT + Turning while moving fast in a Kart
    if (
      input.drift &&
      !this.isDrifting &&
      Math.abs(steerInput) > 0 &&
      forwardSpeed > 26 &&
      this.vehicleType === 'kart'
    ) {
      this.isDrifting = true;
      this.driftDir = Math.sign(steerInput);
      this.driftCharge = 0;
      this.hopVel = 5.5;
      window.soundEngine.playHop();
    }

    // Active Drifting vs Normal Steering
    if (this.isDrifting) {
      if (!input.drift || forwardSpeed < 18) {
        // Released SHIFT: Trigger Mini-Turbo if charged!
        if (this.driftCharge >= 0.85) {
          this.boostTimer = 1.65;
          this.isSuperBoost = true;
          window.soundEngine.playBoost(true);
        } else if (this.driftCharge >= 0.4) {
          this.boostTimer = 1.05;
          this.isSuperBoost = false;
          window.soundEngine.playBoost(false);
        }
        this.isDrifting = false;
        this.driftDir = 0;
        this.driftCharge = 0;
      } else {
        // Charge drift turbo faster when steering deeper into the turn
        const sharpen = steerInput === this.driftDir ? 1.35 : 0.75;
        this.driftCharge = Math.min(1.0, this.driftCharge + dt * 0.55 * sharpen);

        // Smooth wide-to-tight drift angular turn rate
        const driftTurnRate = (this.driftDir * 1.65 + steerInput * 0.75);
        this.heading += driftTurnRate * dt;

        // Controlled outward drift slide (lower lateral grip so kart sweeps around corners)
        lateralSpeed *= Math.pow(0.92, dt * 60);
      }
    } else {
      // Normal Steering with Speed-Sensitive Turn Radius
      const speedFactor = Math.min(1, Math.abs(forwardSpeed) / 18);
      const baseTurn = this.vehicleType === 'boat' ? 1.7 : 2.15;
      const reverseSign = forwardSpeed >= -0.5 ? 1 : -1;
      this.heading += steerInput * baseTurn * speedFactor * reverseSign * dt;

      // High lateral tire grip (water has slightly looser grip for boats)
      const grip = this.vehicleType === 'boat' ? 0.88 : 0.78;
      lateralSpeed *= Math.pow(grip, dt * 60);
    }

    // Reconstruct world velocity from updated forward & lateral components
    const newForward = new THREE.Vector3(Math.sin(this.heading), 0, Math.cos(this.heading));
    const newRight = new THREE.Vector3(Math.cos(this.heading), 0, -Math.sin(this.heading));

    this.velocity
      .copy(newForward)
      .multiplyScalar(forwardSpeed)
      .addScaledVector(newRight, lateralSpeed);

    this.position.addScaledVector(this.velocity, dt);
    this.speed = forwardSpeed;

    // Use Item (E or Space)
    if (input.useItem && this.heldItem) {
      this.activateItem(allRacers, hazards);
      input.useItem = false;
    }
  }

  updateAI(dt, curve, effectiveMax) {
    const lookAheadT = (this.splineT + 0.025) % 1;
    const targetPt = curve.getPointAt(lookAheadT);
    const tangent = curve.getTangentAt(lookAheadT).normalize();
    const right = new THREE.Vector3().crossVectors(tangent, new THREE.Vector3(0, 1, 0)).normalize();
    targetPt.addScaledVector(right, this.laneOffset);

    const desiredHeading = Math.atan2(targetPt.x - this.position.x, targetPt.z - this.position.z);
    let diff = desiredHeading - this.heading;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;

    this.heading += Math.max(-2.5 * dt, Math.min(2.5 * dt, diff * 4.5 * dt));
    const targetSpeed = effectiveMax * this.aiSpeedFactor;
    this.speed += (targetSpeed - this.speed) * 2.4 * dt;

    const forward = new THREE.Vector3(Math.sin(this.heading), 0, Math.cos(this.heading));
    this.velocity.copy(forward).multiplyScalar(this.speed);
    this.position.addScaledVector(this.velocity, dt);
  }

  activateItem(allRacers, hazards) {
    const item = this.heldItem;
    this.heldItem = null;

    if (item === 'TURBO MUSHROOM') {
      this.boostTimer = 1.9;
      this.isSuperBoost = true;
      if (this.isPlayer) window.soundEngine.playBoost(true);
    } else if (item === 'HOMING SHELL') {
      let target = null;
      let minDist = Infinity;
      allRacers.forEach(other => {
        if (other !== this && other.totalProgress > this.totalProgress) {
          const d = this.position.distanceTo(other.position);
          if (d < minDist) {
            minDist = d;
            target = other;
          }
        }
      });
      if (target) {
        target.spinTimer = 1.3;
        if (this.isPlayer) window.soundEngine.playHit();
      }
    } else if (item === 'BANANA PEEL') {
      const behind = this.position.clone().add(
        new THREE.Vector3(-Math.sin(this.heading) * 4.0, 0.3, -Math.cos(this.heading) * 4.0)
      );
      hazards.push(behind);
    }
  }

  constrainToTrack(curve, roadWidth) {
    // High-resolution spline sampling for large maps
    const samples = 300;
    let bestT = this.splineT;
    let minDistSq = Infinity;

    for (let i = 0; i < samples; i++) {
      const t = i / samples;
      const pt = curve.getPointAt(t);
      const dx = pt.x - this.position.x;
      const dz = pt.z - this.position.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < minDistSq) {
        minDistSq = dSq;
        bestT = t;
      }
    }

    const deltaT = bestT - this.splineT;
    if (deltaT < -0.65) {
      this.lap += 1;
    } else if (deltaT > 0.65) {
      this.lap -= 1;
    }

    this.splineT = bestT;
    this.totalProgress = (this.lap - 1) + this.splineT;

    const closestPt = curve.getPointAt(bestT);
    const tangent = curve.getTangentAt(bestT).normalize();
    const right = new THREE.Vector3().crossVectors(tangent, new THREE.Vector3(0, 1, 0)).normalize();

    this.position.y += (closestPt.y - this.position.y) * 0.28;

    const offsetVec = this.position.clone().sub(closestPt);
    const lateral = offsetVec.dot(right);
    const maxLateral = roadWidth * 0.47;

    if (Math.abs(lateral) > maxLateral) {
      const clamped = Math.sign(lateral) * maxLateral;
      this.position.x = closestPt.x + right.x * clamped;
      this.position.z = closestPt.z + right.z * clamped;
      this.velocity.multiplyScalar(0.92);
      this.speed *= 0.92;
    }
  }
}

window.Racer = Racer;
