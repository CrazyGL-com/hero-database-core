import { jsx as _jsx } from "react/jsx-runtime";
import * as React from 'react';
import * as THREE from 'three';
import { useHeroAnimationFrame, createDeterministicRandom } from '@crazygl/core';
/* Ring-buffer of in-flight pulses.
   Sizing: pulses last `PULSE_LIFETIME` seconds and at max `pulseRate=3/s`
   we emit 3*2 = 6 simultaneously visible pulses. 8 slots gives margin
   without wasting uniforms.
   At lower rates we simply leave most slots inactive (age > lifetime). */
const PULSE_SLOTS = 8;
const PULSE_LIFETIME = 2.0;
/* ------------------------------------------------------------------------
   Studio HDRI (equirect, 1024x512). Catalog rule: NO horizontal continuous
   structure — vertical gradient + discrete radial softboxes scattered
   across lat/long.
   ------------------------------------------------------------------------ */
function makeStudioEnv() {
    const W = 1024;
    const H = 512;
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext('2d');
    // Vertical sky→floor gradient: cool top, deep navy floor.
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0.0, '#c4d0e6');
    sky.addColorStop(0.45, '#2a3144');
    sky.addColorStop(0.6, '#0a0e1a');
    sky.addColorStop(1.0, '#02030a');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);
    const boxes = [
        // Bright cool key — top-left.
        { x: W * 0.18, y: H * 0.22, r: 260, core: '#ffffff', halo: '#dbe4ff' },
        // Warm kicker — top-right (gives a faint warm hint on the back edge).
        { x: W * 0.78, y: H * 0.18, r: 200, core: '#ffe9d4', halo: '#a07a55' },
        // Cooler fill — mid-left.
        { x: W * 0.05, y: H * 0.42, r: 110, core: '#aabbff', halo: '#4e5e8a' },
        // Small accents scattered around the upper hemisphere.
        { x: W * 0.4, y: H * 0.08, r: 55, core: '#ffffff', halo: '#ffffff' },
        { x: W * 0.62, y: H * 0.32, r: 50, core: '#ffffff', halo: '#ffffff' },
        { x: W * 0.92, y: H * 0.4, r: 45, core: '#ffffff', halo: '#ffffff' },
        // Floor pool: keep the floor very dark.
        { x: W * 0.35, y: H * 0.96, r: 120, core: '#03040a', halo: '#02030600' },
        { x: W * 0.7, y: H * 0.95, r: 100, core: '#03040a', halo: '#02030600' },
    ];
    ctx.globalCompositeOperation = 'lighter';
    for (const b of boxes) {
        const g = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.r);
        g.addColorStop(0.0, b.core);
        g.addColorStop(0.4, b.halo);
        const fade = b.halo.length === 9 ? b.halo.slice(0, 7) + '00' : b.halo + '00';
        g.addColorStop(1.0, fade);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
    }
    ctx.globalCompositeOperation = 'source-over';
    return cv;
}
/* ------------------------------------------------------------------------
   Soft contact-shadow texture for the floor. Radial gradient baked once.
   Cheaper and more reliable than ContactShadows under headless capture.
   ------------------------------------------------------------------------ */
function makeContactShadow() {
    const S = 512;
    const cv = document.createElement('canvas');
    cv.width = S;
    cv.height = S;
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, S, S);
    const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    g.addColorStop(0.0, 'rgba(0,0,0,0.78)');
    g.addColorStop(0.35, 'rgba(0,0,0,0.4)');
    g.addColorStop(0.7, 'rgba(0,0,0,0.08)');
    g.addColorStop(1.0, 'rgba(0,0,0,0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);
    return cv;
}
export default function DatabaseCoreStage(props) {
    const { rootRef, size, input, seed, reducedMotion, diskCount, diskColor, seamColor, glowIntensity, coreHeight, pulseRate, pulseStrength, pulseColor, satelliteCount, satelliteColor, satelliteOrbitRadius, autoRotate, autoRotateSpeed, parallaxStrength, transparent, } = props;
    const canvasRef = React.useRef(null);
    const rendererRef = React.useRef(null);
    const sceneRef = React.useRef(null);
    const cameraRef = React.useRef(null);
    const coreGroupRef = React.useRef(null);
    const satellitesGroupRef = React.useRef(null);
    const floorMatRef = React.useRef(null);
    const diskMatRef = React.useRef(null);
    const diskMeshesRef = React.useRef([]);
    const satMeshesRef = React.useRef([]);
    const satMatRef = React.useRef(null);
    const envRTRef = React.useRef(null);
    const pmremRef = React.useRef(null);
    const envLoadedRef = React.useRef(false);
    const startMsRef = React.useRef(0);
    // Pulse ring buffer — preallocated. Each slot stores the START TIME of
    // the pulse (in elapsed seconds). A slot is "active" when
    // (elapsed - startTime) is within [0, PULSE_LIFETIME].
    const pulseStartsRef = React.useRef(new Float32Array(PULSE_SLOTS));
    const pulseSlotRef = React.useRef(0);
    const nextPulseAtRef = React.useRef(0);
    // Shared uniforms for both the seam (disk material onBeforeCompile) and
    // the floor pulse-ring shader. Same objects → one update per frame.
    const sharedU = React.useRef({
        u_time: { value: 0 },
        u_pulseStarts: { value: new Float32Array(PULSE_SLOTS) },
        u_pulseStrength: { value: 1.0 },
        u_pulseColor: { value: new THREE.Color(0x62f0ff) },
        u_seamColor: { value: new THREE.Color(0x62f0ff) },
        u_glowIntensity: { value: 1.0 },
        u_diskBottoms: { value: new Float32Array(16) }, // up to 16 disks tracked
        u_diskCount: { value: 0 },
        u_seamWidth: { value: 0.012 },
        u_coreRadius: { value: 1.0 },
        u_pulseLifetime: { value: PULSE_LIFETIME },
    }).current;
    const yawRef = React.useRef(0);
    const pitchRef = React.useRef(0);
    const elapsedRef = React.useRef(0);
    const autoYawRef = React.useRef(0);
    // One-time scene + renderer + lights + floor.
    React.useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas)
            return;
        const renderer = new THREE.WebGLRenderer({
            canvas,
            antialias: true,
            alpha: true,
            premultipliedAlpha: false,
            powerPreference: 'high-performance',
        });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.0;
        renderer.setClearColor(0x000000, 0);
        rendererRef.current = renderer;
        const scene = new THREE.Scene();
        // HDRI-flash defence: never set scene.background to an equirect.
        scene.background = null;
        sceneRef.current = scene;
        const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 80);
        // The core's visible centroid sits at world y = coreCentreY (recomputed
        // when disks rebuild). Camera looks at that y so the subject overlaps
        // the heading copy (which sits at canvas vertical middle via flex).
        camera.position.set(0, 0.15, 7.0);
        camera.lookAt(0, 0.0, 0);
        cameraRef.current = camera;
        // Soft fill lights — primary illumination is the HDRI env. These
        // only keep the front faces from going pure black at boot time.
        const key = new THREE.DirectionalLight(0xffffff, 0.45);
        key.position.set(-3, 4, 4);
        scene.add(key);
        const fill = new THREE.DirectionalLight(0x5a6c9a, 0.22);
        fill.position.set(3, 1, -2);
        scene.add(fill);
        const hemi = new THREE.HemisphereLight(0x3a445e, 0x05070d, 0.25);
        scene.add(hemi);
        // Root core group (yaw/parallax target).
        const coreGroup = new THREE.Group();
        scene.add(coreGroup);
        coreGroupRef.current = coreGroup;
        const satGroup = new THREE.Group();
        scene.add(satGroup);
        satellitesGroupRef.current = satGroup;
        // PMREM HDRI.
        pmremRef.current = new THREE.PMREMGenerator(renderer);
        pmremRef.current.compileEquirectangularShader();
        startMsRef.current = performance.now();
        const cv = makeStudioEnv();
        const eqTex = new THREE.CanvasTexture(cv);
        eqTex.mapping = THREE.EquirectangularReflectionMapping;
        eqTex.colorSpace = THREE.SRGBColorSpace;
        const rt = pmremRef.current.fromEquirectangular(eqTex);
        eqTex.dispose();
        envRTRef.current = rt;
        scene.environment = rt.texture;
        envLoadedRef.current = true;
        // Floor: a horizontal plane at y = floorY.
        // Two layers:
        //   1. A baked soft contact-shadow (CanvasTexture) plane — gives the
        //      core a grounded feel without a real shadow map.
        //   2. A shader plane on top that draws the expanding pulse rings
        //      (additive). The shader is a single-wavefront Gaussian per
        //      active pulse.
        const FLOOR_SIZE = 18;
        // Contact-shadow plane.
        const shadowTex = new THREE.CanvasTexture(makeContactShadow());
        shadowTex.colorSpace = THREE.SRGBColorSpace;
        const shadowMat = new THREE.MeshBasicMaterial({
            map: shadowTex,
            transparent: true,
            opacity: 0.9,
            depthWrite: false,
            toneMapped: false,
            color: 0xffffff,
            blending: THREE.NormalBlending,
        });
        const shadowMesh = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 4.4), shadowMat);
        shadowMesh.rotation.x = -Math.PI / 2;
        shadowMesh.position.y = -1.18; // slightly above the pulse plane
        shadowMesh.renderOrder = 0;
        scene.add(shadowMesh);
        // Pulse-ring plane.
        // Coordinate spaces in this shader:
        //   vWorldXZ — world x,z of this fragment on the floor plane.
        //              The plane is rotated -90° around X so the geometry's
        //              local y becomes world z. We compute vWorldXZ by
        //              transforming local position through modelMatrix.
        //   u_time   — elapsed seconds since stage mount.
        //   u_pulseStarts[i] — start time of the i-th in-flight pulse;
        //                     a pulse is active when (u_time - start) is in
        //                     [0, u_pulseLifetime].
        const floorMat = new THREE.ShaderMaterial({
            transparent: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
            uniforms: {
                u_time: sharedU.u_time,
                u_pulseStarts: sharedU.u_pulseStarts,
                u_pulseStrength: sharedU.u_pulseStrength,
                u_pulseColor: sharedU.u_pulseColor,
                u_pulseLifetime: sharedU.u_pulseLifetime,
            },
            vertexShader: `
				varying vec2 vWorldXZ;
				void main() {
					vec4 wp = modelMatrix * vec4(position, 1.0);
					vWorldXZ = wp.xz;
					gl_Position = projectionMatrix * viewMatrix * wp;
				}
			`,
            fragmentShader: `
				precision highp float;
				varying vec2 vWorldXZ;
				uniform float u_time;
				uniform float u_pulseStarts[${PULSE_SLOTS}];
				uniform float u_pulseStrength;
				uniform vec3  u_pulseColor;
				uniform float u_pulseLifetime;

				// Single-wavefront Gaussian ring expanding at constant speed
				// from the origin on the XZ plane. Catalog rule: NOT a
				// concentric sin train.
				void main() {
					float r = length(vWorldXZ);
					float ringSpeed = 2.6;   // world units / second
					float ringWidth = 0.10;  // world units
					float acc = 0.0;
					for (int i = 0; i < ${PULSE_SLOTS}; i++) {
						float age = u_time - u_pulseStarts[i];
						if (age < 0.0 || age > u_pulseLifetime) continue;
						float radius = age * ringSpeed;
						float d = (r - radius) / ringWidth;
						float ring = exp(-d * d);
						// Fade with age: bright at birth, dim at death.
						float lifeFade = 1.0 - smoothstep(0.0, u_pulseLifetime, age);
						// Falloff with distance from origin so the rings
						// don't dominate the far edges.
						float distFade = 1.0 - smoothstep(0.5, 5.5, r);
						acc += ring * lifeFade * distFade;
					}
					vec3 col = u_pulseColor * acc * u_pulseStrength * 1.6;
					float alpha = clamp(acc * u_pulseStrength * 1.4, 0.0, 1.0);
					gl_FragColor = vec4(col, alpha);
				}
			`,
        });
        floorMatRef.current = floorMat;
        const floorMesh = new THREE.Mesh(new THREE.PlaneGeometry(FLOOR_SIZE, FLOOR_SIZE), floorMat);
        floorMesh.rotation.x = -Math.PI / 2;
        floorMesh.position.y = -1.2;
        floorMesh.renderOrder = 1;
        scene.add(floorMesh);
        return () => {
            renderer.dispose();
            pmremRef.current?.dispose();
            pmremRef.current = null;
            envRTRef.current?.dispose();
            envRTRef.current = null;
            shadowTex.dispose();
            shadowMat.dispose();
            shadowMesh.geometry.dispose();
            floorMesh.geometry.dispose();
            floorMat.dispose();
            // Dispose disks/satellites — they're rebuilt in their own effects
            // but we still need to clean up on full unmount.
            for (const m of diskMeshesRef.current) {
                m.geometry.dispose();
            }
            diskMeshesRef.current = [];
            if (diskMatRef.current) {
                diskMatRef.current.dispose();
                diskMatRef.current = null;
            }
            for (const m of satMeshesRef.current) {
                m.geometry.dispose();
            }
            satMeshesRef.current = [];
            if (satMatRef.current) {
                satMatRef.current.dispose();
                satMatRef.current = null;
            }
            rendererRef.current = null;
            sceneRef.current = null;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    // Resize.
    React.useEffect(() => {
        const renderer = rendererRef.current;
        const camera = cameraRef.current;
        if (!renderer || !camera)
            return;
        const w = Math.max(1, Math.floor(size.width));
        const h = Math.max(1, Math.floor(size.height));
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
    }, [size.width, size.height]);
    // Build / rebuild the disk stack when topology changes (count, height).
    // Style-only sliders (colors, glow intensity) are pushed into uniforms
    // without rebuilding.
    React.useEffect(() => {
        const coreGroup = coreGroupRef.current;
        if (!coreGroup)
            return;
        // Tear down old.
        for (const m of diskMeshesRef.current) {
            coreGroup.remove(m);
            m.geometry.dispose();
        }
        diskMeshesRef.current = [];
        if (diskMatRef.current) {
            diskMatRef.current.dispose();
            diskMatRef.current = null;
        }
        const count = Math.max(3, Math.min(12, Math.round(diskCount)));
        // Total core height (worldspace) — coreHeight = 1.0 ≈ 1.5 units.
        const totalH = 1.5 * coreHeight;
        const gap = 0.018; // visible seam gap
        const diskH = (totalH - gap * (count - 1)) / count;
        const radius = 1.0;
        // Single shared material for all disks (cheaper than per-mesh, and
        // the onBeforeCompile seam injection runs once).
        const mat = new THREE.MeshPhysicalMaterial({
            color: new THREE.Color(diskColor),
            metalness: 0.45,
            roughness: 0.32,
            clearcoat: 0.35,
            clearcoatRoughness: 0.55,
            // Subtle anisotropy along the cylinder's circumference for the
            // "machined enclosure" feel.
            anisotropy: 0.6,
            anisotropyRotation: Math.PI / 2,
            envMapIntensity: 1.1,
        });
        injectSeamShader(mat, sharedU);
        diskMatRef.current = mat;
        // Build N cylinder meshes, stacked along Y. Centre the stack on y = 0.
        const cyl = new THREE.CylinderGeometry(radius, radius, diskH, 96, 1, false);
        const bottoms = new Float32Array(16);
        const stackBottom = -totalH / 2;
        for (let i = 0; i < count; i++) {
            const mesh = new THREE.Mesh(cyl.clone(), mat);
            const y = stackBottom + diskH / 2 + i * (diskH + gap);
            mesh.position.y = y;
            coreGroup.add(mesh);
            diskMeshesRef.current.push(mesh);
            // Record the world-y of this disk's BOTTOM face — used by the
            // seam shader to light up the seam between this disk and the
            // one below. (For i=0 this sits below the stack and won't be
            // near any other surface, so it just won't appear.)
            bottoms[i] = stackBottom + i * (diskH + gap);
        }
        // Top-face seam of the LAST disk would be at totalH/2 + minor; we
        // don't need a seam there since there's nothing above. We mark
        // extras as a far-away sentinel so the loop in the shader skips them.
        for (let i = count; i < 16; i++)
            bottoms[i] = 1e6;
        // Push disk-bottom positions into the shared uniform array so the
        // seam shader can find seams from any disk fragment.
        sharedU.u_diskBottoms.value.set(bottoms);
        sharedU.u_diskCount.value = count;
        // Seam width in world units. Slightly larger than the geometric gap
        // so the glow extends a bit onto each disk's face.
        sharedU.u_seamWidth.value = Math.max(gap * 1.4, 0.018);
        sharedU.u_coreRadius.value = radius;
        // Disposing the source geometry — each mesh got its own clone.
        cyl.dispose();
    }, [diskCount, coreHeight, diskColor, sharedU]);
    // Live mirrors for style-only sliders that DON'T rebuild geometry.
    React.useEffect(() => {
        sharedU.u_seamColor.value.set(seamColor);
    }, [seamColor, sharedU]);
    React.useEffect(() => {
        sharedU.u_glowIntensity.value = glowIntensity;
    }, [glowIntensity, sharedU]);
    React.useEffect(() => {
        sharedU.u_pulseColor.value.set(pulseColor);
    }, [pulseColor, sharedU]);
    React.useEffect(() => {
        sharedU.u_pulseStrength.value = pulseStrength;
    }, [pulseStrength, sharedU]);
    React.useEffect(() => {
        const mat = diskMatRef.current;
        if (mat)
            mat.color.set(diskColor);
    }, [diskColor]);
    // Build / rebuild the satellite ring when count changes.
    React.useEffect(() => {
        const group = satellitesGroupRef.current;
        if (!group)
            return;
        for (const m of satMeshesRef.current) {
            group.remove(m);
            m.geometry.dispose();
        }
        satMeshesRef.current = [];
        if (satMatRef.current) {
            satMatRef.current.dispose();
            satMatRef.current = null;
        }
        const count = Math.max(0, Math.min(12, Math.round(satelliteCount)));
        if (count === 0)
            return;
        const mat = new THREE.MeshStandardMaterial({
            color: new THREE.Color(satelliteColor),
            emissive: new THREE.Color(satelliteColor),
            emissiveIntensity: 0.7,
            metalness: 0.3,
            roughness: 0.4,
        });
        satMatRef.current = mat;
        // Deterministic per-satellite shape variety.
        const rng = createDeterministicRandom(seed).next;
        const geoms = [];
        const pick = (n) => Math.floor(rng() * n);
        for (let i = 0; i < count; i++) {
            const kind = pick(3);
            let g;
            const s = 0.08 + rng() * 0.04;
            if (kind === 0)
                g = new THREE.OctahedronGeometry(s, 0);
            else if (kind === 1)
                g = new THREE.BoxGeometry(s * 1.4, s * 0.6, s * 0.6);
            else
                g = new THREE.IcosahedronGeometry(s, 0);
            geoms.push(g);
        }
        for (let i = 0; i < count; i++) {
            const mesh = new THREE.Mesh(geoms[i], mat);
            // Store deterministic per-sat orbit data on userData.
            mesh.userData.cgOrbit = {
                phase: rng() * Math.PI * 2,
                speed: 0.25 + rng() * 0.35, // rad/s
                tilt: (rng() - 0.5) * 0.25, // radians
                yOffset: (rng() - 0.5) * 0.55, // world units
                ellipse: 0.85 + rng() * 0.3, // x:z ratio
                spin: rng() * Math.PI * 2, // self-rotation seed
                spinSpeed: 0.6 + rng() * 1.4,
            };
            group.add(mesh);
            satMeshesRef.current.push(mesh);
        }
    }, [satelliteCount, seed]);
    // Live colour mirror.
    React.useEffect(() => {
        const mat = satMatRef.current;
        if (mat) {
            mat.color.set(satelliteColor);
            mat.emissive.set(satelliteColor);
        }
    }, [satelliteColor]);
    useHeroAnimationFrame(rootRef, ({ delta }) => {
        const renderer = rendererRef.current;
        const scene = sceneRef.current;
        const camera = cameraRef.current;
        const coreGroup = coreGroupRef.current;
        const satGroup = satellitesGroupRef.current;
        if (!renderer || !scene || !camera || !coreGroup)
            return;
        // HDRI flash guard.
        const now = performance.now();
        if (!envLoadedRef.current && now - startMsRef.current < 1500) {
            renderer.setClearColor(0x000000, 0);
            renderer.clear();
            return;
        }
        const dt = reducedMotion ? 0 : Math.min(delta, 0.066);
        elapsedRef.current += dt;
        const t = elapsedRef.current;
        sharedU.u_time.value = t;
        // Pulse emission — push a new pulse into the ring buffer every
        // 1/pulseRate seconds. The same buffer drives both the floor
        // ring shader and the seam flash on the disk material, so all
        // pulse-driven motion stays synchronised.
        if (pulseRate > 0.001 && !reducedMotion) {
            if (t >= nextPulseAtRef.current) {
                pulseStartsRef.current[pulseSlotRef.current] = t;
                sharedU.u_pulseStarts.value.set(pulseStartsRef.current);
                pulseSlotRef.current = (pulseSlotRef.current + 1) % PULSE_SLOTS;
                const interval = 1 / Math.max(0.05, pulseRate);
                nextPulseAtRef.current = t + interval;
            }
        }
        // Pointer parallax — camera-driven, not object-driven. Keeping the
        // disk meshes axis-aligned in world space lets the seam shader use
        // world-Y to find seams without per-disk uniforms (and stays stable
        // when the user drags the pointer to a corner). px,py in [-1,+1].
        const px = (input?.x ?? 0.5) * 2 - 1;
        const py = (input?.y ?? 0.5) * 2 - 1;
        // Camera orbits a small sphere around the core's centroid.
        const targetYaw = -px * (Math.PI / 18) * parallaxStrength; // ±10°
        const targetPitch = py * (Math.PI / 36) * parallaxStrength; // ±5°
        const ease = 1 - Math.exp(-Math.max(0.001, delta) * 5.0);
        yawRef.current += (targetYaw - yawRef.current) * ease;
        pitchRef.current += (targetPitch - pitchRef.current) * ease;
        const camDist = 7.0;
        const camTargetY = 0.0;
        const cy = yawRef.current;
        const cp = pitchRef.current;
        // Spherical → cartesian around (0, camTargetY, 0).
        camera.position.set(Math.sin(cy) * Math.cos(cp) * camDist, camTargetY + Math.sin(cp) * camDist + 0.15 /* slight overhead so the floor reads */, Math.cos(cy) * Math.cos(cp) * camDist);
        camera.lookAt(0, camTargetY, 0);
        // Auto-rotate yaw — applied only to the CORE GROUP. Yaw is rotation
        // around Y; cylinders are symmetric around Y, so their world-Y
        // doesn't change and the seam shader stays accurate.
        if (autoRotate && !reducedMotion) {
            autoYawRef.current += autoRotateSpeed * dt;
        }
        coreGroup.rotation.y = autoYawRef.current;
        coreGroup.rotation.x = 0;
        if (satGroup) {
            // Satellites are NOT auto-spun with the core — they have their
            // own per-sat orbital speeds. Reset any inherited rotation.
            satGroup.rotation.y = 0;
            satGroup.rotation.x = 0;
        }
        // Per-satellite orbit + spin update.
        for (const m of satMeshesRef.current) {
            const o = m.userData.cgOrbit;
            if (!o)
                continue;
            const angle = o.phase + t * o.speed;
            const r = satelliteOrbitRadius;
            // Slight Y wobble for organic motion.
            const wob = Math.sin(t * 0.9 + o.phase) * 0.06;
            m.position.set(Math.cos(angle) * r * o.ellipse, o.yOffset + wob, Math.sin(angle) * r);
            // Tilt the orbit plane via per-sat tilt around X.
            m.position.y += Math.sin(angle) * o.tilt * r * 0.4;
            m.rotation.x = o.spin + t * o.spinSpeed * 0.6;
            m.rotation.y = o.spin + t * o.spinSpeed;
        }
        renderer.render(scene, camera);
    });
    return _jsx("canvas", { ref: canvasRef, className: "crazygl-dbcore-canvas", "aria-hidden": "true" });
}
/* ------------------------------------------------------------------------
   Seam-glow shader injection on the disk material.

   We add a `vWorldPos` varying so the fragment knows its world position.
   In the fragment we compute the minimum distance from this fragment's
   world-Y to any disk's bottom-face world-Y (the seam positions). Where
   that distance is small AND the fragment lies on a cylindrical SIDE
   (i.e. its world-XZ length is close to the core radius), we add an
   emissive band tinted by u_seamColor.

   Pulse coupling: each in-flight pulse adds a brightness boost
   to the seam glow that decays with age, giving a synchronised flash
   through the core at the moment each pulse emits.
   ------------------------------------------------------------------------ */
function injectSeamShader(mat, sharedU) {
    mat.onBeforeCompile = (shader) => {
        shader.uniforms.u_seamColor = sharedU.u_seamColor;
        shader.uniforms.u_glowIntensity = sharedU.u_glowIntensity;
        shader.uniforms.u_diskBottoms = sharedU.u_diskBottoms;
        shader.uniforms.u_diskCount = sharedU.u_diskCount;
        shader.uniforms.u_seamWidth = sharedU.u_seamWidth;
        shader.uniforms.u_coreRadius = sharedU.u_coreRadius;
        shader.uniforms.u_pulseStarts = sharedU.u_pulseStarts;
        shader.uniforms.u_pulseStrength = sharedU.u_pulseStrength;
        shared_u_time(shader, sharedU);
        shader.uniforms.u_pulseLifetime = sharedU.u_pulseLifetime;
        // --- Vertex: emit world position. ---
        shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>
			varying vec3 vWorldPos;`);
        shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
			vWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
        // --- Fragment: declare uniforms & varying. ---
        shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
			uniform vec3  u_seamColor;
			uniform float u_glowIntensity;
			uniform float u_diskBottoms[16];
			uniform int   u_diskCount;
			uniform float u_seamWidth;
			uniform float u_coreRadius;
			uniform float u_pulseStarts[8];
			uniform float u_pulseStrength;
			uniform float u_time;
			uniform float u_pulseLifetime;
			varying vec3 vWorldPos;`);
        // --- Add the seam glow at the very end of the fragment, after all
        // regular shading has been composed into gl_FragColor. ---
        shader.fragmentShader = shader.fragmentShader.replace('#include <dithering_fragment>', `#include <dithering_fragment>
			{
				// Distance from this fragment's world-y to the nearest seam.
				float bestD = 1e6;
				for (int i = 0; i < 16; i++) {
					if (i >= u_diskCount) break;
					float seamY = u_diskBottoms[i];
					float d = abs(vWorldPos.y - seamY);
					bestD = min(bestD, d);
				}
				// Limit to the cylindrical SIDE (not the top/bottom caps)
				// by gating on world-XZ length being close to the radius.
				float radial = length(vWorldPos.xz);
				float sideMask = smoothstep(u_coreRadius * 0.92, u_coreRadius * 0.99, radial);
				float seamMask = exp(- pow(bestD / max(u_seamWidth, 0.001), 2.0));

				// Pulse brightness boost: each active pulse adds a brief
				// flash to the seam that peaks at birth and decays.
				float pulseFlash = 0.0;
				for (int i = 0; i < 8; i++) {
					float age = u_time - u_pulseStarts[i];
					if (age < 0.0 || age > u_pulseLifetime) continue;
					// Peak right at birth, decay over ~0.5s.
					float k = exp(-age * 3.5);
					pulseFlash += k;
				}
				pulseFlash *= u_pulseStrength;

				vec3 glow = u_seamColor * (u_glowIntensity + pulseFlash * 0.9);
				gl_FragColor.rgb += glow * seamMask * sideMask;
			}`);
    };
    mat.needsUpdate = true;
}
// We rely on shader.uniforms.u_time being shared with the floor shader
// material so a single per-frame `sharedU.u_time.value = t` updates both.
// onBeforeCompile clones the uniforms map for the injected program, so we
// have to alias the SAME uniform object — not a copy.
function shared_u_time(shader, sharedU) {
    shader.uniforms.u_time = sharedU.u_time;
}
