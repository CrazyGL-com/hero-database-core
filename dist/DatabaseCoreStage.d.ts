import * as React from 'react';
interface StageProps {
    rootRef: React.RefObject<HTMLElement | null>;
    size: {
        width: number;
        height: number;
        dpr: number;
    };
    input: {
        x: number;
        y: number;
        active: boolean;
    };
    seed: number;
    reducedMotion: boolean;
    diskCount: number;
    diskColor: string;
    seamColor: string;
    glowIntensity: number;
    coreHeight: number;
    pulseRate: number;
    pulseStrength: number;
    pulseColor: string;
    satelliteCount: number;
    satelliteColor: string;
    satelliteOrbitRadius: number;
    autoRotate: boolean;
    autoRotateSpeed: number;
    parallaxStrength: number;
    transparent: boolean;
}
export default function DatabaseCoreStage(props: StageProps): import("react/jsx-runtime").JSX.Element;
export {};
