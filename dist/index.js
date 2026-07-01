import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import * as React from 'react';
import CrazyGLWrapper, { useContent, useHeroReady, } from '@crazygl/core';
import metadata from './metadata.json';
import './style.css';
/* ─────────────────────────────────────────────────────────────────────────
   Database Core

   Concept
     A stack of cylindrical disks at screen centre — the classic database
     icon, elevated to a hero-worthy 3D object. Disks rotate slowly around
     the vertical axis; thin emissive seams glow between disks; a floor
     plane carries expanding ring pulses ("queries hitting the core"); a
     ring of small satellite shapes orbits the core (queries / indexes /
     replicas the user can dial up or down).

   Physics statement
     - Disks are short cylinders with MeshPhysicalMaterial (metalness 0.4,
       roughness 0.35, anisotropy 0.6 along the top circumference for the
       brushed-metal feel of a server enclosure). Each disk is a single
       Cylinder geometry; the "seam" between two stacked disks is rendered
       by injecting an emissive band into the disk's fragment shader where
       the world-space Y is near a disk boundary (computed via
       `vWorldY = (modelMatrix * vec4(position, 1)).y`). This keeps the
       seam straight under rotation and arbitrary camera angles without
       any extra geometry.
     - Pulses live in a small ring buffer of timestamps. Each frame we
       push the elapsed time into the buffer at the next slot when the
       pulse interval is exceeded; the floor shader then expands each
       active pulse as a single-wavefront Gaussian ring on the ground
       plane (catalog rule: NOT a `sin(d*k - age*c)` concentric train,
       which produces bullseyes). The same buffer drives an extra
       emissive flash in the seam shader so the disks light up at the
       moment of each pulse.
     - Satellites are small octahedra on slightly elliptical, slightly
       tilted orbits. Each gets a deterministic phase so the ring looks
       composed rather than co-incident.
     - Floor is a soft contact-shadow texture (a radial gradient baked
       into a canvas) on a transparent plane, plus the pulse-ring shader
       layered on top via additive blending. Cheaper than a real
       shadow map and never aliases.

   Coordinate spaces
     world   — three world units. Disks centred at origin. Floor at
               y = floorY (just below the bottom disk).
     ndcUV   — clip-space [-1,+1] (camera-driven; never used directly
               for pulse math, which is world-space-based).
     u_input — wrapper pointer (0..1, top-left origin). Drives parallax
               on the camera, not on any geometry.

   References
     - Three.js MeshPhysicalMaterial source (Cook-Torrance + clearcoat,
       Karis "Real Shading in UE4" 2013).
     - Single-wavefront Gaussian ring expansion from the skill catalog
       (Water-surface section), adapted for a horizontal floor plane.
     - Material.onBeforeCompile pattern from
       packages/heroes/hero-black-glass-reveal/BlackGlassStage.tsx.
   ───────────────────────────────────────────────────────────────────────── */
const DatabaseCoreStage = React.lazy(() => import('./DatabaseCoreStage'));
function makeClickHandler(prop) {
    return (e) => {
        if (typeof prop === 'function') {
            e.preventDefault();
            prop(e);
            return;
        }
        if (typeof prop === 'string' && prop.length > 0) {
            e.preventDefault();
            if (typeof window !== 'undefined')
                window.location.href = prop;
            return;
        }
    };
}
function DatabaseCoreHero(props) {
    const { size, input, seed, reducedMotion, rootRef, 
    // Core
    diskCount = 4, diskColor = '#9aa6c2', seamColor = '#62f0ff', glowIntensity = 0.6, coreHeight = 1.45, 
    // Pulses
    pulseRate = 0.7, pulseStrength = 1.3, pulseColor = '#62f0ff', 
    // Satellites
    satelliteCount = 6, satelliteColor = '#ffffff', satelliteOrbitRadius = 2.4, 
    // Motion
    autoRotate = true, autoRotateSpeed = 0.26, parallaxStrength = 0.74, 
    // Background
    transparentBackground = false, bgColor = '#070a12', bgGradient = '#0e1322', 
    // CTA
    ctaLabel = 'Start free', onCTAClick, } = props;
    const content = useContent(props);
    useHeroReady(props);
    const [mounted, setMounted] = React.useState(false);
    React.useEffect(() => setMounted(true), []);
    const showCTA = props.contentType === 'heading' &&
        typeof ctaLabel === 'string' &&
        ctaLabel.trim().length > 0;
    const ctaClick = React.useMemo(() => makeClickHandler(onCTAClick), [onCTAClick]);
    const stageStyle = {
        position: 'absolute',
        inset: 0,
        zIndex: 0,
        overflow: 'hidden',
    };
    if (transparentBackground) {
        stageStyle.background = 'transparent';
    }
    else {
        // Radial vignette: brighter centre fading to bg edge. If the user
        // sets bgGradient == bgColor it collapses to a flat fill.
        stageStyle.background = `radial-gradient(120% 80% at 50% 60%, ${bgGradient} 0%, ${bgColor} 78%)`;
    }
    return (_jsxs(_Fragment, { children: [_jsx("crazygl-stage", { style: stageStyle, children: mounted ? (_jsx(React.Suspense, { fallback: null, children: _jsx(DatabaseCoreStage, { rootRef: rootRef, size: size, input: input, seed: seed, reducedMotion: reducedMotion, diskCount: Math.round(diskCount), diskColor: diskColor, seamColor: seamColor, glowIntensity: glowIntensity, coreHeight: coreHeight, pulseRate: pulseRate, pulseStrength: pulseStrength, pulseColor: pulseColor, satelliteCount: Math.round(satelliteCount), satelliteColor: satelliteColor, satelliteOrbitRadius: satelliteOrbitRadius, autoRotate: !!autoRotate, autoRotateSpeed: autoRotateSpeed, parallaxStrength: parallaxStrength, transparent: !!transparentBackground }) })) : null }), _jsx("crazygl-content", { style: {
                    position: 'absolute',
                    inset: 0,
                    display: 'flex',
                    alignItems: 'center',
                    zIndex: 1,
                    pointerEvents: 'none',
                }, children: _jsxs("div", { className: "crazygl-dbcore-content", children: [content.node, showCTA ? (_jsx("div", { className: "crazygl-dbcore-cta-row", children: _jsx("button", { type: "button", className: "crazygl-dbcore-cta", onClick: ctaClick, style: {
                                    // Use the seam glow as the CTA highlight so the
                                    // CTA visually belongs to the scene.
                                    '--cgl-dbcore-cta-glow': seamColor,
                                }, children: ctaLabel }) })) : null] }) })] }));
}
export { metadata };
export default function DatabaseCore(props) {
    return (_jsx(CrazyGLWrapper, { hero: DatabaseCoreHero, metadata: metadata, ...props }));
}
