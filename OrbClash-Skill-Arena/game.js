/* =========================================================
   ORBCLASH: SKILL ARENA
   Integrated Main Menu + Story Mode + Shop + Arena + Power-ups
   HTML5 Canvas / Vanilla JavaScript
========================================================= */
"use strict";

/* =========================================================
   1. DOM, CANVAS, AND CONSTANTS
========================================================= */
const WIDTH = 960;
const HEIGHT = 540;
const BALL_RADIUS = 26;
const SAVE_KEY = "orbclash_save_v2";
const LEGACY_SAVE_KEY = "orbclash_shop_data";

const menuCanvas = document.getElementById("gameCanvas");
const menuCtx = menuCanvas.getContext("2d");
const battleCanvas = document.getElementById("battleCanvas");
const battleCtx = battleCanvas.getContext("2d");

const screens = {
    main: document.getElementById("mainMenu"),
    story: document.getElementById("storyMenu"),
    settings: document.getElementById("settingsMenu"),
    shop: document.getElementById("shopMenu"),
    gameplay: document.getElementById("gameplayMenu")
};

let musicEngine = null;
let sceneTransitionTimer = null;
let sceneTransitionToken = 0;

function showScreen(target) {
    const screen = typeof target === "string" ? document.getElementById(target) : target;
    if (!screen) return;

    const currentScreen = document.querySelector(".screen.active");
    if (currentScreen === screen) return;

    // Menu, Story, Shop, and Settings share the same musical theme.
    // Arena uses a faster arrangement of that same theme.
    if (musicEngine) musicEngine.setMode(screen.id === "gameplayMenu" ? "arena" : "menu");

    const loader = document.getElementById("sceneLoader");
    const useArenaTransition = screen.id === "gameplayMenu" || currentScreen?.id === "gameplayMenu";

    function activateTargetScreen() {
        document.querySelectorAll(".screen").forEach(item => item.classList.remove("active"));
        screen.classList.add("active");
        if (screen.id !== "gameplayMenu") {
            if (typeof setBattlePaused === "function" && battle?.paused) {
                setBattlePaused(false, "menu", { silent: true });
            }
            if (typeof hideBattleResultOverlay === "function") {
                hideBattleResultOverlay();
            }
        }
        if (screen.id === "mainMenu" && typeof updateMainMenuShowcase === "function") {
            updateMainMenuShowcase();
        }
        if (screen.id === "storyMenu" && typeof updateStoryLoadoutChip === "function") {
            updateStoryLoadoutChip();
            updateStageCards();
            updateStageSelection(selectedLevel);
        }
    }

    if (!loader || !useArenaTransition) {
        sceneTransitionToken++;
        if (sceneTransitionTimer) clearTimeout(sceneTransitionTimer);
        if (loader) loader.classList.remove("is-visible", "is-revealing");
        activateTargetScreen();
        return;
    }

    const labels = {
        mainMenu: "MENU UTAMA",
        storyMenu: "STORY MODE",
        settingsMenu: "PENGATURAN",
        shopMenu: "SKILL BALL SHOP",
        gameplayMenu: "MENYIAPKAN ARENA"
    };
    const label = document.getElementById("loadingLabel");
    if (label) label.textContent = labels[screen.id] || "MEMUAT";

    const token = ++sceneTransitionToken;
    if (sceneTransitionTimer) clearTimeout(sceneTransitionTimer);
    loader.classList.remove("is-revealing");
    loader.classList.add("is-visible");

    // Branded clash wipe reserved for entering/exiting the Battle Arena.
    sceneTransitionTimer = setTimeout(() => {
        if (token !== sceneTransitionToken) return;
        activateTargetScreen();
        loader.classList.add("is-revealing");
        sceneTransitionTimer = setTimeout(() => {
            if (token !== sceneTransitionToken) return;
            loader.classList.remove("is-visible", "is-revealing");
        }, 160);
    }, 150);
}

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

function randomBetween(min, max) {
    return min + Math.random() * (max - min);
}

function safeGetStorage(key) {
    try { return localStorage.getItem(key); }
    catch (_) { return null; }
}

function safeSetStorage(key, value) {
    try { localStorage.setItem(key, String(value)); }
    catch (_) {}
}


/* =========================================================
   1A. ORBCLASH MUSIC ENGINE (MP3 BGM + WEB AUDIO FALLBACK)
   - Menu / Lobby / Story / Shop / Settings: assets/bgm/lobby.mp3
   - Battle Arena: assets/bgm/arena.mp3
   Audio begins after the first user interaction (browser autoplay policy).
========================================================= */
function createMusicEngine() {
    const BGM_SRCS = {
        menu: "assets/bgm/lobby.mp3",
        arena: "assets/bgm/arena.mp3"
    };
    const BGM_GAIN_SCALE = 0.65;

    let currentMode = "menu";
    let isUnlocked = false;
    let savedVolume = getInitialMusicVolume();
    let activeMode = null;
    let fadeTimer = null;
    let duckFactor = 1;

    // HTMLAudioElement streams large MP3 BGMs immediately without decode delay
    // and works cleanly on both HTTP/Live Server and local file:// opens.
    const tracks = {};
    const failedTracks = {};

    // Procedural fallback state (only used if MP3 BGM fails to load).
    let context = null;
    let masterGain = null;
    let activeTrackGain = null;
    let scheduler = null;
    let stepIndex = 0;
    let nextStepTime = 0;
    let noiseBuffer = null;

    const progression = [
        { root: 45, notes: [57, 60, 64, 69] },
        { root: 41, notes: [53, 57, 60, 65] },
        { root: 36, notes: [48, 52, 55, 60] },
        { root: 43, notes: [55, 59, 62, 67] }
    ];
    const menuPattern = [0, 2, 1, 2, 3, 2, 1, 2];
    const arenaPattern = [0, 2, 3, 2, 1, 2, 3, 2];

    function getInitialMusicVolume() {
        const raw = safeGetStorage("orbclashMusic");
        const value = raw === null ? 70 : Number(raw);
        return Number.isFinite(value) ? clamp(value, 0, 100) : 70;
    }

    function targetAudioVolume() {
        return clamp((savedVolume / 100) * BGM_GAIN_SCALE * duckFactor, 0, 1);
    }

    function ensureTrack(mode) {
        if (tracks[mode]) return tracks[mode];
        const audio = new Audio(BGM_SRCS[mode]);
        audio.loop = true;
        audio.preload = "auto";
        audio.volume = 0;
        audio.addEventListener("error", () => {
            failedTracks[mode] = true;
            if (isUnlocked && currentMode === mode) startFallbackSynth(mode);
        });
        tracks[mode] = audio;
        return audio;
    }

    function midiToHz(note) {
        return 440 * Math.pow(2, (note - 69) / 12);
    }

    function setupSynth() {
        if (context) return true;
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) return false;
        context = new AudioContextClass();
        masterGain = context.createGain();
        masterGain.gain.value = (savedVolume / 100) * 0.55;
        masterGain.connect(context.destination);
        noiseBuffer = context.createBuffer(1, context.sampleRate, context.sampleRate);
        const data = noiseBuffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
        return true;
    }

    function playTone(frequency, startAt, duration, volume, waveform, destination, cutoff = 4200) {
        if (!context || !destination) return;
        const oscillator = context.createOscillator();
        const filter = context.createBiquadFilter();
        const envelope = context.createGain();
        oscillator.type = waveform;
        oscillator.frequency.setValueAtTime(frequency, startAt);
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(cutoff, startAt);
        envelope.gain.setValueAtTime(0.0001, startAt);
        envelope.gain.exponentialRampToValueAtTime(Math.max(0.0002, volume), startAt + 0.025);
        envelope.gain.setValueAtTime(Math.max(0.0002, volume), startAt + Math.max(0.03, duration * 0.58));
        envelope.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
        oscillator.connect(filter);
        filter.connect(envelope);
        envelope.connect(destination);
        oscillator.start(startAt);
        oscillator.stop(startAt + duration + 0.035);
    }

    function playNoise(startAt, duration, volume, highpassHz, destination) {
        if (!context || !noiseBuffer || !destination) return;
        const source = context.createBufferSource();
        const filter = context.createBiquadFilter();
        const envelope = context.createGain();
        source.buffer = noiseBuffer;
        filter.type = "highpass";
        filter.frequency.setValueAtTime(highpassHz, startAt);
        envelope.gain.setValueAtTime(0.0001, startAt);
        envelope.gain.exponentialRampToValueAtTime(Math.max(0.0002, volume), startAt + 0.008);
        envelope.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
        source.connect(filter);
        filter.connect(envelope);
        envelope.connect(destination);
        source.start(startAt);
        source.stop(startAt + duration + 0.02);
    }

    function playKick(startAt, destination, volume = 0.075) {
        if (!context) return;
        const oscillator = context.createOscillator();
        const envelope = context.createGain();
        oscillator.type = "sine";
        oscillator.frequency.setValueAtTime(115, startAt);
        oscillator.frequency.exponentialRampToValueAtTime(48, startAt + 0.13);
        envelope.gain.setValueAtTime(volume, startAt);
        envelope.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.16);
        oscillator.connect(envelope);
        envelope.connect(destination);
        oscillator.start(startAt);
        oscillator.stop(startAt + 0.18);
    }

    function scheduleMusicStep(step, time, mode, destination, beatDuration) {
        const chordIndex = Math.floor(step / 8) % progression.length;
        const position = step % 8;
        const chord = progression[chordIndex];
        const duration = beatDuration * (mode === "menu" ? 0.92 : 0.72);

        if (mode === "menu") {
            if (position === 0) {
                chord.notes.forEach((note, index) => {
                    playTone(midiToHz(note - 12), time, beatDuration * 7.4, 0.028 + (index === 0 ? 0.008 : 0), "sine", destination, 1100);
                });
            }
            const note = chord.notes[menuPattern[position]] + 12;
            playTone(midiToHz(note), time, duration, 0.060, "triangle", destination, 2600);
            if (position === 4) playTone(midiToHz(chord.notes[2] + 24), time, beatDuration * 1.7, 0.020, "sine", destination, 3800);
            return;
        }

        if (position === 0) {
            chord.notes.slice(0, 3).forEach(note => {
                playTone(midiToHz(note - 12), time, beatDuration * 7.2, 0.022, "sawtooth", destination, 900);
            });
        }
        const melodyNote = chord.notes[arenaPattern[position]] + 12;
        playTone(midiToHz(melodyNote), time, duration, 0.060, "triangle", destination, 3400);
        if (position === 0 || position === 4) {
            playTone(midiToHz(chord.root), time, beatDuration * 1.25, 0.070, "triangle", destination, 500);
            playKick(time, destination, 0.078);
        }
        if (position === 2 || position === 6) playNoise(time, 0.12, 0.034, 1500, destination);
        if (position % 2 === 1) playNoise(time, 0.035, 0.012, 6500, destination);
    }

    function stopFallbackSynth() {
        if (scheduler) clearInterval(scheduler);
        scheduler = null;
        if (activeTrackGain && context) {
            const oldGain = activeTrackGain;
            activeTrackGain = null;
            oldGain.gain.cancelScheduledValues(context.currentTime);
            oldGain.gain.setValueAtTime(Math.max(0.0001, oldGain.gain.value), context.currentTime);
            oldGain.gain.linearRampToValueAtTime(0.0001, context.currentTime + 0.25);
            setTimeout(() => { try { oldGain.disconnect(); } catch (_) {} }, 320);
        }
    }

    function startFallbackSynth(mode) {
        if (!setupSynth() || !isUnlocked) return;
        if (context.state === "suspended") context.resume().catch(() => {});
        stopFallbackSynth();

        const trackGain = context.createGain();
        trackGain.gain.setValueAtTime(0.0001, context.currentTime);
        trackGain.gain.linearRampToValueAtTime(1, context.currentTime + 0.6);
        trackGain.connect(masterGain);
        activeTrackGain = trackGain;

        const bpm = mode === "arena" ? 112 : 88;
        const beatDuration = 60 / bpm / 2;
        stepIndex = 0;
        nextStepTime = context.currentTime + 0.08;

        scheduler = setInterval(() => {
            if (!context || context.state !== "running") return;
            while (nextStepTime < context.currentTime + 0.22) {
                scheduleMusicStep(stepIndex, nextStepTime, mode, trackGain, beatDuration);
                nextStepTime += beatDuration;
                stepIndex++;
            }
        }, 70);
    }

    function startTrack(mode) {
        if (!isUnlocked) return;
        if (failedTracks[mode]) {
            startFallbackSynth(mode);
            return;
        }
        stopFallbackSynth();

        const nextAudio = ensureTrack(mode);
        const prevMode = mode === "arena" ? "menu" : "arena";
        const prevAudio = tracks[prevMode];
        activeMode = mode;

        if (nextAudio.paused) {
            nextAudio.currentTime = 0;
            nextAudio.volume = 0;
            nextAudio.play().catch(() => {
                // Retry fallback only if the file actually errored.
                if (failedTracks[mode]) startFallbackSynth(mode);
            });
        }

        if (fadeTimer) clearInterval(fadeTimer);
        fadeTimer = setInterval(() => {
            const target = targetAudioVolume();
            const step = 0.08;
            let done = true;

            if (prevAudio && !prevAudio.paused) {
                if (prevAudio.volume > step) {
                    prevAudio.volume = Math.max(0, prevAudio.volume - step);
                    done = false;
                } else {
                    prevAudio.volume = 0;
                    prevAudio.pause();
                }
            }

            if (nextAudio) {
                if (Math.abs(nextAudio.volume - target) > 0.02) {
                    const dir = nextAudio.volume < target ? 1 : -1;
                    nextAudio.volume = clamp(nextAudio.volume + dir * step, 0, 1);
                    done = false;
                } else {
                    nextAudio.volume = target;
                }
            }

            if (done) {
                clearInterval(fadeTimer);
                fadeTimer = null;
            }
        }, 35);
    }

    // Eagerly prepare both BGM audio elements so mode switches are instant.
    ensureTrack("menu");
    ensureTrack("arena");

    return {
        unlock() {
            isUnlocked = true;
            if (activeMode !== currentMode) startTrack(currentMode);
            else {
                const current = ensureTrack(currentMode);
                if (current.paused && !failedTracks[currentMode]) startTrack(currentMode);
            }
        },
        setMode(mode) {
            const nextMode = mode === "arena" ? "arena" : "menu";
            if (currentMode === nextMode && activeMode === nextMode) return;
            currentMode = nextMode;
            if (isUnlocked) startTrack(currentMode);
        },
        setVolume(value) {
            savedVolume = clamp(Number(value) || 0, 0, 100);
            const activeAudio = tracks[activeMode || currentMode];
            if (activeAudio && !activeAudio.paused && !fadeTimer) {
                activeAudio.volume = targetAudioVolume();
            }
            if (masterGain && context) {
                masterGain.gain.setTargetAtTime((savedVolume / 100) * 0.55 * duckFactor, context.currentTime, 0.06);
            }
        },
        setDucked(ducked) {
            duckFactor = ducked ? 0.45 : 1;
            const activeAudio = tracks[activeMode || currentMode];
            if (activeAudio && !activeAudio.paused && !fadeTimer) {
                activeAudio.volume = targetAudioVolume();
            }
            if (masterGain && context) {
                masterGain.gain.setTargetAtTime((savedVolume / 100) * 0.55 * duckFactor, context.currentTime, 0.08);
            }
        }
    };
}

musicEngine = createMusicEngine();

/* =========================================================
   1B. ORBCLASH SFX ENGINE (MP3 ASSETS + WEB AUDIO SYNTHESIS)
   Uses custom MP3 assets from assets/sfx/ for UI, collisions,
   skills, and pickups, with Web Audio synthesis for remaining GDD cues.
========================================================= */
function createSfxEngine() {
    let context = null;
    let masterGain = null;
    let noiseBuffer = null;
    let isUnlocked = false;
    let preloadStarted = false;
    let savedVolume = getInitialSfxVolume();

    const SFX_CLIPS = {
        buttonClick: { src: "assets/sfx/button-click.mp3", gain: 0.72, maxDuration: 0.75, fadeOut: 0.15, cooldown: 0.06 },
        buttonConfirm: { src: "assets/sfx/button-confirm.mp3", gain: 0.72, maxDuration: 1.35, fadeOut: 0.35, cooldown: 0.1 },
        wallBounce: { src: "assets/sfx/collision-wall.mp3", gain: 0.65, maxDuration: 0.45, fadeOut: 0.1, cooldown: 0.065 },
        ballClash: { src: "assets/sfx/collision-ball.mp3", gain: 0.72, maxDuration: 0.65, fadeOut: 0.18, cooldown: 0.09 },
        bumperBoing: { src: "assets/sfx/bumper-boing.mp3", gain: 0.75, maxDuration: 1.05, fadeOut: 0.25, cooldown: 0.1 },
        destroy: { src: "assets/sfx/destroy.mp3", gain: 0.8, maxDuration: 1.2, fadeOut: 0.2, cooldown: 0.2 },
        eatApple: { src: "assets/sfx/eat-apple.mp3", gain: 0.75, maxDuration: 1.25, fadeOut: 0.2, cooldown: 0.12 },
        fireball: { src: "assets/sfx/fireball.mp3", gain: 0.78, maxDuration: 1.7, fadeOut: 0.3, cooldown: 0.22 },
        freeze: { src: "assets/sfx/freeze.mp3", gain: 0.72, maxDuration: 1.75, fadeOut: 0.4, cooldown: 0.22 },
        laser: { src: "assets/sfx/laser.mp3", gain: 0.56, maxDuration: 1.15, fadeOut: 0.35, cooldown: 0.35 },
        powerup: { src: "assets/sfx/powerup.mp3", gain: 0.65, maxDuration: 1.9, fadeOut: 0.45, cooldown: 0.18 },
        shield: { src: "assets/sfx/shield.mp3", gain: 0.8, maxDuration: 0.9, fadeOut: 0.15, cooldown: 0.16 },
        sword: { src: "assets/sfx/sword.mp3", gain: 0.78, maxDuration: 1.1, fadeOut: 0.2, cooldown: 0.2 }
    };

    const decodedBuffers = {};
    const lastPlayedAt = {};
    const fallbackPools = {};

    function getInitialSfxVolume() {
        const raw = safeGetStorage("orbclashSFX");
        const value = raw === null ? 80 : Number(raw);
        return Number.isFinite(value) ? clamp(value, 0, 100) : 80;
    }

    function setup() {
        if (context) return true;
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) return false;

        context = new AudioContextClass();
        masterGain = context.createGain();
        masterGain.gain.value = savedVolume / 100;
        masterGain.connect(context.destination);

        noiseBuffer = context.createBuffer(1, context.sampleRate, context.sampleRate);
        const data = noiseBuffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
        return true;
    }

    function preloadClips() {
        if (preloadStarted || !context) return;
        preloadStarted = true;
        Object.entries(SFX_CLIPS).forEach(([key, clip]) => {
            fetch(clip.src)
                .then(response => {
                    if (!response.ok) throw new Error(`HTTP ${response.status}`);
                    return response.arrayBuffer();
                })
                .then(buffer => context.decodeAudioData(buffer))
                .then(decoded => { decodedBuffers[key] = decoded; })
                .catch(() => {
                    // Keep HTMLAudio fallback ready when running from file:// or restricted origins.
                });
        });
    }

    function canTrigger(key, cooldownSec) {
        const now = performance.now() / 1000;
        if (now - (lastPlayedAt[key] || 0) < cooldownSec) return false;
        lastPlayedAt[key] = now;
        return true;
    }

    function playFallbackHtmlAudio(key, clip, volumeScale = 1) {
        if (savedVolume <= 0) return;
        try {
            const pool = fallbackPools[key] || (fallbackPools[key] = []);
            let audio = pool.find(item => item.paused || item.ended);
            if (!audio && pool.length < 3) {
                audio = new Audio(clip.src);
                audio.preload = "auto";
                pool.push(audio);
            }
            if (!audio) audio = pool[0];
            audio.currentTime = 0;
            audio.volume = clamp((savedVolume / 100) * clip.gain * volumeScale, 0, 1);
            audio.play().catch(() => {});
            if (clip.maxDuration > 0 && clip.maxDuration < 3) {
                clearTimeout(audio._stopTimer);
                audio._stopTimer = setTimeout(() => {
                    try { audio.pause(); audio.currentTime = 0; } catch (_) {}
                }, clip.maxDuration * 1000);
            }
        } catch (_) {}
    }

    function playClip(key, options = {}) {
        const clip = SFX_CLIPS[key];
        if (!clip || savedVolume <= 0) return;
        if (!canTrigger(key, options.cooldown ?? clip.cooldown)) return;

        const volumeScale = options.volume ?? 1;
        if (!context || !masterGain || !decodedBuffers[key]) {
            playFallbackHtmlAudio(key, clip, volumeScale);
            return;
        }
        if (context.state === "suspended") context.resume().catch(() => {});

        const buffer = decodedBuffers[key];
        const source = context.createBufferSource();
        const gainNode = context.createGain();
        source.buffer = buffer;
        if (options.rate && Number.isFinite(options.rate)) {
            source.playbackRate.value = clamp(options.rate, 0.5, 2.0);
        }

        const now = context.currentTime;
        const rate = source.playbackRate.value || 1;
        const duration = Math.min(buffer.duration / rate, clip.maxDuration || buffer.duration);
        const fadeOut = Math.min(clip.fadeOut || 0.12, duration * 0.45);
        const peakGain = clamp(clip.gain * volumeScale, 0.01, 1.15);

        gainNode.gain.setValueAtTime(peakGain, now);
        if (duration > fadeOut + 0.02) {
            gainNode.gain.setValueAtTime(peakGain, now + duration - fadeOut);
        }
        gainNode.gain.exponentialRampToValueAtTime(0.0001, now + duration);

        source.connect(gainNode);
        gainNode.connect(masterGain);
        source.start(now);
        source.stop(now + duration + 0.03);
    }

    function playTone(freqStart, freqEnd, duration, volume, type = "sine", delay = 0) {
        if (!context || !masterGain || savedVolume <= 0) return;
        const now = context.currentTime + delay;
        const osc = context.createOscillator();
        const gain = context.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(Math.max(20, freqStart), now);
        if (freqEnd && freqEnd !== freqStart) {
            osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + duration);
        }
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(volume, now + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
        osc.connect(gain);
        gain.connect(masterGain);
        osc.start(now);
        osc.stop(now + duration + 0.025);
    }

    function playNoiseBurst(duration, volume, filterType, freqStart, freqEnd, q = 1.4, delay = 0) {
        if (!context || !masterGain || !noiseBuffer || savedVolume <= 0) return;
        const now = context.currentTime + delay;
        const source = context.createBufferSource();
        const filter = context.createBiquadFilter();
        const gain = context.createGain();
        source.buffer = noiseBuffer;
        filter.type = filterType;
        filter.Q.value = q;
        filter.frequency.setValueAtTime(freqStart, now);
        if (freqEnd && freqEnd !== freqStart) {
            filter.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), now + duration);
        }
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(volume, now + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
        source.connect(filter);
        filter.connect(gain);
        gain.connect(masterGain);
        source.start(now);
        source.stop(now + duration + 0.025);
    }

    function playSynth(key, options = {}) {
        if (savedVolume <= 0) return;
        if (!isUnlocked) return;
        if (!setup()) return;
        if (context.state === "suspended") context.resume().catch(() => {});

        switch (key) {
            case "spikeHit": {
                if (!canTrigger("spikeHit", 0.14)) return;
                playTone(145, 48, 0.18, 0.34, "sawtooth");
                playNoiseBurst(0.14, 0.25, "bandpass", 1400, 320, 1.2);
                break;
            }
            case "voltStun": {
                if (!canTrigger("voltStun", 0.18)) return;
                playTone(980, 420, 0.09, 0.24, "sawtooth");
                playTone(1350, 620, 0.11, 0.2, "square", 0.045);
                playNoiseBurst(0.18, 0.22, "highpass", 2400, 4800, 1.5);
                break;
            }
            case "blazeBurst": {
                if (!canTrigger("blazeBurst", 0.22)) return;
                playNoiseBurst(0.32, 0.26, "bandpass", 950, 260, 1.1);
                playTone(190, 82, 0.24, 0.22, "sawtooth");
                break;
            }
            case "webTrap": {
                if (!canTrigger("webTrap", 0.16)) return;
                playTone(540, 240, 0.1, 0.2, "triangle");
                playNoiseBurst(0.09, 0.15, "bandpass", 2600, 1200, 2.5);
                break;
            }
            case "vampireDrain": {
                if (!canTrigger("vampireDrain", 0.18)) return;
                playTone(390, 145, 0.24, 0.26, "sine");
                playTone(590, 220, 0.2, 0.16, "triangle", 0.05);
                break;
            }
            case "arcaneCast": {
                if (!canTrigger("arcaneCast", 0.16)) return;
                playTone(460, 880, 0.14, 0.18, "sine");
                playTone(690, 1120, 0.12, 0.11, "triangle", 0.03);
                break;
            }
            case "coin": {
                if (!canTrigger("coin", 0.08)) return;
                playTone(987.77, 987.77, 0.09, 0.26, "sine", 0);
                playTone(1318.51, 1318.51, 0.24, 0.28, "triangle", 0.07);
                playTone(1975.53, 1975.53, 0.18, 0.12, "sine", 0.11);
                break;
            }
            case "aimTick": {
                if (!canTrigger("aimTick", 0.25)) return;
                const urgent = !!options.urgent;
                playTone(urgent ? 1240 : 880, urgent ? 920 : 720, 0.045, urgent ? 0.2 : 0.11, "triangle");
                break;
            }
            case "launchWhoosh": {
                if (!canTrigger("launchWhoosh", 0.18)) return;
                playNoiseBurst(0.28, 0.28, "bandpass", 360, 1750, 1.4);
                playTone(210, 520, 0.18, 0.18, "sine");
                break;
            }
            case "equip": {
                if (!canTrigger("equip", 0.08)) return;
                playTone(523.25, 783.99, 0.11, 0.18, "triangle");
                break;
            }
            case "suddenDeath": {
                if (!canTrigger("suddenDeath", 0.5)) return;
                playTone(620, 620, 0.11, 0.25, "sawtooth", 0);
                playTone(880, 880, 0.16, 0.25, "sawtooth", 0.14);
                break;
            }
            case "victory": {
                if (!canTrigger("victory", 0.4)) return;
                [523.25, 659.25, 783.99, 1046.5].forEach((hz, idx) => {
                    playTone(hz, hz, 0.22, 0.24, "triangle", idx * 0.09);
                });
                break;
            }
            case "defeat": {
                if (!canTrigger("defeat", 0.4)) return;
                [392.0, 349.23, 293.66].forEach((hz, idx) => {
                    playTone(hz, hz * 0.94, 0.26, 0.24, "sawtooth", idx * 0.13);
                });
                break;
            }
            case "hitImpact": {
                if (!canTrigger("hitImpact", 0.07)) return;
                const heavy = !!options.heavy;
                const clashWin = !!options.clashWin;
                const playerHit = !!options.playerHit;
                const intensity = clamp(options.intensity ?? (heavy ? 0.9 : 0.6), 0.35, 1.0);
                // 1. Instant sub-bass impact thump
                playTone(heavy ? 185 : 158, 44, heavy ? 0.18 : 0.13, 0.34 * intensity, "sine");
                // 2. Crisp zero-latency transient crack
                playNoiseBurst(heavy ? 0.095 : 0.065, 0.28 * intensity, "bandpass", heavy ? 2500 : 1950, 560, 1.3);
                // 3. Metallic orb collision clink
                playTone(580 + randomBetween(-35, 35), 290, 0.09, 0.16 * intensity, "triangle");
                // 4. Heavy / damage crunch bite
                if (heavy || playerHit) {
                    playTone(playerHit ? 225 : 275, 86, 0.12, 0.18 * intensity, "sawtooth", 0.008);
                }
                // 5. Clash Boost dominance power surge harmonic
                if (clashWin) {
                    playTone(740, 1110, 0.14, 0.2, "triangle", 0.01);
                    playTone(1110, 1480, 0.16, 0.14, "sine", 0.03);
                }
                break;
            }
            case "hitDamage": {
                if (!canTrigger("hitDamage", 0.08)) return;
                const heavy = !!options.heavy;
                playTone(heavy ? 210 : 250, 88, 0.11, heavy ? 0.24 : 0.18, "sawtooth");
                playNoiseBurst(0.06, 0.18, "bandpass", 1600, 480, 1.4);
                break;
            }
            case "ballTap": {
                if (!canTrigger("ballTap", 0.09)) return;
                playTone(820 + randomBetween(-50, 50), 460, 0.055, 0.12, "triangle");
                playNoiseBurst(0.035, 0.08, "highpass", 2200, 1400, 1.2);
                break;
            }
            case "shieldBlock": {
                if (!canTrigger("shieldBlock", 0.1)) return;
                playTone(880, 1320, 0.12, 0.2, "sine");
                playTone(1320, 1020, 0.15, 0.14, "triangle", 0.02);
                playNoiseBurst(0.05, 0.1, "highpass", 3200, 1800, 1.8);
                break;
            }
            case "pauseOpen": {
                if (!canTrigger("pauseOpen", 0.08)) return;
                playTone(520, 390, 0.09, 0.16, "triangle");
                playTone(390, 310, 0.1, 0.12, "sine", 0.045);
                break;
            }
            case "pauseClose": {
                if (!canTrigger("pauseClose", 0.08)) return;
                playTone(390, 520, 0.08, 0.15, "triangle");
                playTone(520, 680, 0.1, 0.14, "sine", 0.045);
                break;
            }
        }
    }

    return {
        unlock() {
            if (!setup()) return;
            isUnlocked = true;
            if (context.state === "suspended") context.resume().catch(() => {});
            preloadClips();
        },
        setVolume(value) {
            savedVolume = clamp(Number(value) || 0, 0, 100);
            if (masterGain && context) {
                masterGain.gain.setTargetAtTime(savedVolume / 100, context.currentTime, 0.04);
            }
        },
        play(key, options = {}) {
            if (SFX_CLIPS[key]) playClip(key, options);
            else playSynth(key, options);
        }
    };
}

const sfxEngine = createSfxEngine();
const unlockOrbClashAudio = () => {
    musicEngine.unlock();
    sfxEngine.unlock();
};
document.addEventListener("pointerdown", unlockOrbClashAudio, { once: true });
document.addEventListener("keydown", unlockOrbClashAudio, { once: true });

/* =========================================================
   2. GAME DATA FROM THE GDD
========================================================= */
const BALLS = [
    { id: "normal", name: "Normal Ball", hp: 100, price: 0, color: "#a7b0bd", icon: "⚪", role: "Normal", skill: "Tidak Ada", description: "Bola dasar tanpa skill khusus." },
    { id: "web", name: "Web Ball", hp: 100, price: 50, color: "#e5e7eb", icon: "🕸️", role: "Control / Trap", skill: "Ricochet Web Trap", description: "Setelah 2 pantulan dinding, membuat jaring selama 3 detik. Lawan yang menyentuhnya terikat dan menerima 2 damage/detik." },
    { id: "apple", name: "Apple Ball", hp: 110, price: 60, color: "#ef4444", icon: "🍎", role: "Sustain / Trap", skill: "Random Apple Spawn", description: "Memunculkan maksimal 2 apel setiap 3 detik. Diambil sendiri: +6 HP; diambil lawan: -6 HP." },
    { id: "volt", name: "Volt Ball", hp: 85, price: 80, color: "#facc15", icon: "⚡", role: "Speed / Stun", skill: "Electric Stun", description: "Saat menabrak lawan: stun 0,85 detik dan damage listrik 3/detik selama 3 detik. Cooldown 3 detik." },
    { id: "blaze", name: "Blaze Ball", hp: 95, price: 100, color: "#f97316", icon: "🔥", role: "DoT / Area", skill: "Fire Spiral & Burn", description: "Spiral api aktif 4 detik. Lawan di sekitar terkena 4 damage dan Burn 1 damage/detik selama 2 detik." },
    { id: "bastion", name: "Bastion Ball", hp: 130, price: 120, color: "#64748b", icon: "🛡️", role: "Tank", skill: "Iron Bulwark", description: "Mendapat shield 15 damage setiap 6 detik. Shield menyerap damage sebelum HP berkurang." },
    { id: "vampire", name: "Vampire Ball", hp: 95, price: 150, color: "#991b1b", icon: "🩸", role: "Lifesteal", skill: "Crimson Life Drain", description: "Setiap tabrakan memulihkan 50% dari damage HP yang berhasil diberikan kepada lawan." },
    { id: "frost", name: "Frost Ball", hp: 100, price: 180, color: "#38bdf8", icon: "❄️", role: "Control / Burst", skill: "Cryo Freeze", description: "Membekukan lawan 4,5 detik dengan 1 damage/detik. Serangan ke target yang masih beku memberi bonus 6 damage." },
    { id: "laser", name: "Laser Ball", hp: 95, price: 210, color: "#ec4899", icon: "🔴", role: "Hazard", skill: "Prism Laser Beam", description: "Setiap pantulan dinding meninggalkan laser selama 2,5 detik. Lawan yang melintasinya terkena 5 damage." },
    { id: "arcane", name: "Arcane Staff Ball", hp: 90, price: 250, color: "#8b5cf6", icon: "🪄", role: "Ranged Caster", skill: "Homing Fireball", description: "Menembakkan Homing Fireball setiap 3 detik. Proyektil mengejar lawan dan memberi 5 damage." },
    { id: "greatsword", name: "GreatSword Ball", hp: 95, price: 300, color: "#94a3b8", icon: "⚔️", role: "Melee Orbit", skill: "GreatSword Orbit", description: "Pedang berputar mengelilingi bola. Bilah yang mengenai lawan memberi 5 damage." }
];

const BALL_SKIN_SPECS = {
    web: { src: "assets/balls/web.png", scale: 1.03 },
    apple: { src: "assets/balls/apple.png", scale: 1.38 },
    volt: { src: "assets/balls/volt.png", scale: 1.03 },
    blaze: { src: "assets/balls/blaze.png", scale: 1.03 },
    bastion: { src: "assets/balls/bastion.png", scale: 1.03 },
    vampire: { src: "assets/balls/vampire.png", scale: 1.03 },
    frost: { src: "assets/balls/frost.png", scale: 1.08 },
    laser: { src: "assets/balls/laser.png", scale: 1.03 },
    arcane: { src: "assets/balls/arcane.png", scale: 1.03 },
    greatsword: { src: "assets/balls/greatsword.png", scale: 1.09 }
};

const SKILL_SPRITE_SRCS = {
    web: "assets/skills/web.png",
    apple: "assets/skills/apple.png",
    volt: "assets/skills/volt.png",
    blaze: "assets/skills/blaze.png",
    bastion: "assets/skills/bastion.png",
    vampire: "assets/skills/vampire.png",
    frost: "assets/skills/frost.png",
    laser: "assets/skills/laser.png",
    fireball: "assets/skills/fireball.png",
    greatsword: "assets/skills/greatsword.png"
};

function loadSpriteImage(src) {
    const img = new Image();
    img.decoding = "async";
    img.src = src;
    return img;
}

function isSpriteReady(img) {
    return !!img && img.complete && img.naturalWidth > 0;
}

const BALL_SKIN_IMAGES = Object.fromEntries(
    Object.entries(BALL_SKIN_SPECS).map(([id, spec]) => [id, loadSpriteImage(spec.src)])
);
const SKILL_EFFECT_IMAGES = Object.fromEntries(
    Object.entries(SKILL_SPRITE_SRCS).map(([id, src]) => [id, loadSpriteImage(src)])
);

const STAGES = {
    1: { title: "CLASSIC EMPTY ARENA", subtitle: "Duel Klasik · Normal Ball vs Normal Ball", ai: ["normal"], reward: 60, replay: 25, background: "#0e1a2d", tags: [{ text: "DUEL KLASIK" }, { text: "ARENA TERBUKA" }] },
    2: { title: "WALL BARRIER ARENA", subtitle: "AI Acak: Volt Ball atau Blaze Ball", ai: ["volt", "blaze"], reward: 90, replay: 40, background: "#0e1a2d", tags: [{ text: "WALL BARRIER" }, { text: "RICOCHET" }] },
    3: { title: "PINBALL & SPIKE ARENA", subtitle: "AI Acak: Bastion Ball atau Vampire Ball", ai: ["bastion", "vampire"], reward: 130, replay: 60, background: "#0e1a2d", tags: [{ text: "PINBALL BUMPER" }, { text: "SPIKE HAZARD", hazard: true }] },
    4: { title: "SHIFTING TRAP ARENA", subtitle: "AI Acak: Laser Ball atau Frost Ball", ai: ["laser", "frost"], reward: 180, replay: 85, background: "#0e1a2d", tags: [{ text: "DINDING BERGERAK", hazard: true }, { text: "SPIKE BERKALA", hazard: true }] },
    5: { title: "GRAND BOSS ARENA", subtitle: "Boss GreatSword / Arcane · Best of 3", ai: ["greatsword", "arcane"], reward: 260, replay: 120, background: "#0f192c", tags: [{ text: "BEST OF 3" }, { text: "+20% BOSS HP", hazard: true }, { text: "ALL HAZARDS", hazard: true }] }
};

const MAX_BALL_HP = Math.max(...BALLS.map(b => b.hp));

function createOrbVisualHTML(ballId, imgClass = "orb-sprite-img") {
    const config = getBallConfig(ballId);
    const skinSpec = BALL_SKIN_SPECS[config.id];
    if (skinSpec) {
        return `<img class="${imgClass}" src="${skinSpec.src}" alt="${config.name}" draggable="false">`;
    }
    return `<span class="orb-normal-emblem" aria-hidden="true"></span>`;
}

function getSkillSpriteSrc(ballId) {
    if (ballId === "arcane") return SKILL_SPRITE_SRCS.fireball;
    return SKILL_SPRITE_SRCS[ballId] || null;
}

const POWERUPS = {
    shield: { id: "shield", name: "KEBAL", icon: "🛡️", color: "#38bdf8", duration: 5.5, description: "Kebal dari damage tabrakan dan obstacle selama 5,5 detik." },
    clash: { id: "clash", name: "CLASH BOOST", icon: "⚡", color: "#facc15", duration: 5, description: "Kecepatan +40%; memenangkan tabrakan melawan bola tanpa efek ini." },
    phase: { id: "phase", name: "PHASE", icon: "👻", color: "#c084fc", duration: 3.5, description: "Menembus lawan dan kebal dari damage obstacle selama 3,5 detik." }
};
const POWERUP_IDS = Object.keys(POWERUPS);
const MAX_POWERUP_STACK = 3;
const CLASH_SPEED_FACTOR = 1.4;

/* =========================================================
   3. SAVE DATA, GOLD, SHOP, AND PROGRESSION
========================================================= */
function freshSave() {
    return { gold: 0, owned: ["normal"], equipped: "normal", clearedStages: [], trophy: false };
}

function normalizeBallId(value) {
    const key = String(value || "").toLowerCase().replace(/[^a-z]/g, "");
    const aliases = {
        normal: "normal", normalball: "normal", web: "web", webball: "web", spider: "web", spiderball: "web",
        apple: "apple", appleball: "apple", volt: "volt", voltball: "volt", blaze: "blaze", blazeball: "blaze",
        bastion: "bastion", bastionball: "bastion", vampire: "vampire", vampireball: "vampire", frost: "frost", frostball: "frost",
        laser: "laser", laserball: "laser", arcane: "arcane", arcanestaff: "arcane", arcanestaffball: "arcane",
        greatsword: "greatsword", greatswordball: "greatsword"
    };
    return aliases[key] || null;
}

function loadSave() {
    for (const key of [SAVE_KEY, LEGACY_SAVE_KEY]) {
        try {
            const raw = localStorage.getItem(key);
            if (!raw) continue;
            const data = JSON.parse(raw);
            const owned = Array.isArray(data.owned) ? data.owned.map(normalizeBallId).filter(Boolean) : [];
            const equipped = normalizeBallId(data.equipped) || "normal";
            return {
                ...freshSave(),
                ...data,
                gold: Math.max(0, Math.floor(Number(data.gold) || 0)),
                owned: Array.from(new Set(["normal", ...owned])),
                equipped: ["normal", ...owned].includes(equipped) ? equipped : "normal",
                clearedStages: Array.isArray(data.clearedStages) ? data.clearedStages.map(Number).filter(n => n >= 1 && n <= 5) : []
            };
        } catch (error) {
            console.warn("Save OrbClash tidak dapat dibaca:", error);
        }
    }
    return freshSave();
}

let saveData = loadSave();
function persistSave() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(saveData)); }
    catch (error) { console.warn("Gagal menyimpan progres OrbClash:", error); }
}

function getBallConfig(id) {
    return BALLS.find(ball => ball.id === normalizeBallId(id)) || BALLS[0];
}

let inspectedBallId = saveData.equipped || "normal";
let shopFilter = "all";

function renderShopInspector() {
    const ball = getBallConfig(inspectedBallId);
    const owned = saveData.owned.includes(ball.id);
    const equipped = saveData.equipped === ball.id;
    const canAfford = saveData.gold >= ball.price;

    const orbMount = document.getElementById("inspectorOrbMount");
    const statusBadge = document.getElementById("inspectorStatusBadge");
    const nameEl = document.getElementById("inspectorName");
    const roleEl = document.getElementById("inspectorRole");
    const hpVal = document.getElementById("inspectorHpValue");
    const hpFill = document.getElementById("inspectorHpFill");
    const skillIcon = document.getElementById("inspectorSkillIcon");
    const skillName = document.getElementById("inspectorSkillName");
    const skillDesc = document.getElementById("inspectorSkillDesc");
    const priceEl = document.getElementById("inspectorPrice");
    const actionBtn = document.getElementById("inspectorActionBtn");
    if (!orbMount || !actionBtn) return;

    orbMount.style.setProperty("--inspect-color", ball.color);
    orbMount.innerHTML = createOrbVisualHTML(ball.id);
    const inspectorEl = document.getElementById("shopInspector");
    if (inspectorEl) inspectorEl.style.setProperty("--inspect-color", ball.color);

    if (statusBadge) {
        statusBadge.textContent = equipped ? "SEDANG DIGUNAKAN" : owned ? "SUDAH DIMILIKI" : "TERKUNCI";
        statusBadge.className = `status-tag${equipped ? " is-equipped" : owned ? " is-owned" : ""}`;
    }
    if (nameEl) nameEl.textContent = ball.name;
    if (roleEl) roleEl.textContent = ball.role;
    if (hpVal) hpVal.textContent = `${ball.hp} HP`;
    if (hpFill) hpFill.style.width = `${Math.round((ball.hp / MAX_BALL_HP) * 100)}%`;

    if (skillIcon) {
        const spriteSrc = getSkillSpriteSrc(ball.id);
        skillIcon.innerHTML = spriteSrc
            ? `<img src="${spriteSrc}" alt="${ball.skill}" draggable="false">`
            : `<svg class="ic"><use href="#ic-shield"></use></svg>`;
    }
    if (skillName) skillName.textContent = ball.skill;
    if (skillDesc) skillDesc.textContent = ball.description;

    if (priceEl) {
        if (owned) {
            priceEl.innerHTML = `<svg class="ic"><use href="#ic-check"></use></svg> KOLEKSI`;
        } else if (ball.price === 0) {
            priceEl.textContent = "GRATIS";
        } else {
            priceEl.innerHTML = `<svg class="ic ic-coin"><use href="#ic-coin"></use></svg> ${ball.price.toLocaleString("id-ID")} GOLD`;
        }
    }

    actionBtn.className = `arcade-btn btn-lg ${equipped ? "btn-emerald" : owned ? "btn-cobalt" : "btn-gold"}`;
    actionBtn.disabled = equipped || (!owned && !canAfford);
    const face = actionBtn.querySelector(".btn-face");
    if (face) {
        if (equipped) {
            face.innerHTML = `<svg class="ic"><use href="#ic-check"></use></svg><span>SEDANG DIGUNAKAN</span>`;
        } else if (owned) {
            face.innerHTML = `<svg class="ic"><use href="#ic-play"></use></svg><span>EQUIP ORB INI</span>`;
        } else if (canAfford) {
            face.innerHTML = `<svg class="ic"><use href="#ic-coin"></use></svg><span>BELI · ${ball.price} GOLD</span>`;
        } else {
            face.innerHTML = `<svg class="ic"><use href="#ic-lock"></use></svg><span>GOLD KURANG (${ball.price})</span>`;
        }
    }
    actionBtn.onclick = () => {
        if (equipped) return;
        if (owned) equipBall(ball.id);
        else buyBall(ball.id);
    };
}

function renderShop() {
    const grid = document.getElementById("shopGrid");
    const goldLabel = document.getElementById("shopGold");
    const countLabel = document.getElementById("shopCollectionCount");
    if (!grid || !goldLabel) return;
    goldLabel.textContent = saveData.gold.toLocaleString("id-ID");
    if (countLabel) countLabel.textContent = `${saveData.owned.length} / ${BALLS.length}`;
    grid.innerHTML = "";

    const filteredBalls = BALLS.filter(ball => {
        const owned = saveData.owned.includes(ball.id);
        if (shopFilter === "owned") return owned;
        if (shopFilter === "locked") return !owned;
        return true;
    });

    if (!filteredBalls.length) {
        const empty = document.createElement("div");
        empty.className = "shop-empty-state";
        empty.textContent = shopFilter === "locked"
            ? "Semua Skill Ball sudah kamu miliki!"
            : "Tidak ada Skill Ball di kategori ini.";
        grid.appendChild(empty);
        renderShopInspector();
        return;
    }

    if (!filteredBalls.some(b => b.id === inspectedBallId)) {
        inspectedBallId = filteredBalls[0].id;
    }

    filteredBalls.forEach(ball => {
        const owned = saveData.owned.includes(ball.id);
        const equipped = saveData.equipped === ball.id;
        const selected = inspectedBallId === ball.id;
        const card = document.createElement("button");
        card.type = "button";
        card.className = `shop-card${owned ? " is-owned" : ""}${equipped ? " is-equipped" : ""}${selected ? " is-selected" : ""}`;
        card.dataset.ball = ball.id;

        const metaLabel = equipped
            ? `<svg class="ic"><use href="#ic-check"></use></svg> AKTIF`
            : owned
                ? `DIMILIKI`
                : `<svg class="ic"><use href="#ic-coin"></use></svg> ${ball.price}`;

        card.innerHTML = `
            <span class="shop-card-inner">
                <span class="shop-orb">${createOrbVisualHTML(ball.id, "shop-orb-img")}</span>
                <h3>${ball.name.replace(" Ball", "")}</h3>
                <span class="shop-tile-meta">${metaLabel}</span>
            </span>
        `;

        card.addEventListener("click", () => {
            inspectedBallId = ball.id;
            sfxEngine.play("buttonClick");
            grid.querySelectorAll(".shop-card").forEach(el => {
                el.classList.toggle("is-selected", el.dataset.ball === ball.id);
            });
            renderShopInspector();
        });
        card.addEventListener("dblclick", () => {
            if (owned && !equipped) equipBall(ball.id);
        });
        grid.appendChild(card);
    });

    renderShopInspector();
}

document.querySelectorAll(".shop-filter-btn[data-filter]").forEach(btn => {
    btn.addEventListener("click", () => {
        shopFilter = btn.dataset.filter || "all";
        document.querySelectorAll(".shop-filter-btn[data-filter]").forEach(item => {
            const active = item === btn;
            item.classList.toggle("active", active);
            item.setAttribute("aria-selected", String(active));
        });
        sfxEngine.play("buttonClick");
        renderShop();
    });
});

function shopToast(message) {
    const toast = document.getElementById("gameToast");
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("visible");
    clearTimeout(shopToast.timer);
    shopToast.timer = setTimeout(() => toast.classList.remove("visible"), 2200);
}

function buyBall(id) {
    const ball = getBallConfig(id);
    if (saveData.owned.includes(ball.id)) return;
    if (saveData.gold < ball.price) {
        shopToast("Gold kamu belum cukup untuk membeli " + ball.name + ".");
        return;
    }
    saveData.gold -= ball.price;
    saveData.owned.push(ball.id);
    persistSave();
    renderShop();
    updateGoldDisplays();
    updateMainMenuShowcase();
    sfxEngine.play("coin");
    shopToast(ball.name + " berhasil dibeli!");
}

function equipBall(id) {
    const ball = getBallConfig(id);
    if (!saveData.owned.includes(ball.id)) return;
    saveData.equipped = ball.id;
    persistSave();
    renderShop();
    updateMainMenuShowcase();
    updateStoryLoadoutChip();
    sfxEngine.play("buttonConfirm");
    shopToast(ball.name + " dipilih untuk pertandingan berikutnya.");
}

function updateGoldDisplays() {
    const value = saveData.gold.toLocaleString("id-ID");
    document.querySelectorAll("[data-gold-display]").forEach(el => el.textContent = value);
    const shopGold = document.getElementById("shopGold");
    if (shopGold) shopGold.textContent = value;
}

function awardStageWin(stage) {
    const stageData = STAGES[stage];
    if (!stageData || battle.rewardGiven) return 0;
    const firstClear = !saveData.clearedStages.includes(stage);
    const reward = firstClear ? stageData.reward : stageData.replay;
    saveData.gold += reward;
    if (firstClear) saveData.clearedStages.push(stage);
    if (stage === 5) saveData.trophy = true;
    battle.rewardGiven = true;
    persistSave();
    updateStageCards();
    updateGoldDisplays();
    updateMainMenuShowcase();
    sfxEngine.play("coin");
    return reward;
}

function getNextTargetStage() {
    for (let lvl = 1; lvl <= 5; lvl++) {
        if (!saveData.clearedStages.includes(lvl)) return lvl;
    }
    return 5;
}

function updateMainMenuShowcase() {
    const equipped = getBallConfig(saveData.equipped);
    const orbMount = document.getElementById("menuOrbMount");
    const orbName = document.getElementById("menuOrbName");
    const orbRole = document.getElementById("menuOrbRole");
    const orbHp = document.getElementById("menuOrbHp");
    const orbSkillName = document.getElementById("menuOrbSkillName");
    const orbSkillDesc = document.getElementById("menuOrbSkillDesc");

    if (orbMount) orbMount.innerHTML = createOrbVisualHTML(equipped.id);
    if (orbName) orbName.textContent = equipped.name;
    if (orbRole) orbRole.textContent = equipped.role;
    if (orbHp) orbHp.textContent = `${equipped.hp} HP`;
    if (orbSkillName) orbSkillName.textContent = equipped.skill;
    if (orbSkillDesc) orbSkillDesc.textContent = equipped.description;

    const clearedCount = saveData.clearedStages.length;
    const progressText = document.getElementById("menuProgressText");
    if (progressText) progressText.textContent = `${clearedCount} / 5`;

    const nextStage = getNextTargetStage();
    const pips = document.querySelectorAll("#menuProgressPips .pip");
    pips.forEach((pip, index) => {
        const lvl = index + 1;
        pip.classList.toggle("is-cleared", saveData.clearedStages.includes(lvl));
        pip.classList.toggle("is-current", !saveData.clearedStages.includes(lvl) && lvl === nextStage);
    });

    const trophyBadge = document.getElementById("menuTrophyBadge");
    if (trophyBadge) trophyBadge.classList.toggle("hidden", !saveData.trophy);

    const stageData = STAGES[nextStage];
    const codeEl = document.getElementById("menuNextStageCode");
    const titleEl = document.getElementById("menuNextStageTitle");
    const rewardEl = document.getElementById("menuNextStageReward");
    const clearedAll = clearedCount >= 5;
    if (codeEl) codeEl.textContent = clearedAll ? "STAGE 05 · REPLAY" : `STAGE ${String(nextStage).padStart(2, "0")} TERSEDIA`;
    if (titleEl) titleEl.textContent = stageData.title;
    if (rewardEl) {
        const goldVal = clearedAll ? stageData.replay : stageData.reward;
        rewardEl.innerHTML = `<svg class="ic"><use href="#ic-coin"></use></svg> +${goldVal} GOLD`;
    }
}

function updateStoryLoadoutChip() {
    const equipped = getBallConfig(saveData.equipped);
    const orbEl = document.getElementById("storyEquippedOrb");
    const nameEl = document.getElementById("storyEquippedName");
    if (orbEl) orbEl.innerHTML = createOrbVisualHTML(equipped.id);
    if (nameEl) nameEl.textContent = equipped.name;
}

function updateStageCards() {
    document.querySelectorAll(".stage-card[data-level]").forEach(card => {
        const level = Number(card.dataset.level);
        const unlocked = level === 1 || saveData.clearedStages.includes(level - 1);
        const cleared = saveData.clearedStages.includes(level);
        card.disabled = !unlocked;
        card.classList.toggle("locked", !unlocked);
        card.classList.toggle("cleared", cleared);
        const status = card.querySelector(".stage-status");
        if (status) status.textContent = !unlocked ? "TERKUNCI" : cleared ? "SELESAI" : "TERSEDIA";
    });
}

/* =========================================================
   4. MAIN MENU AND NAVIGATION
========================================================= */
let selectedLevel = 1;
const stageCards = [...document.querySelectorAll(".stage-card[data-level]")];
const stageNotice = document.getElementById("stageNotice");
const playStageBtn = document.getElementById("playStageBtn");

function updateStageSelection(level) {
    selectedLevel = level;
    stageCards.forEach(card => card.classList.toggle("selected", Number(card.dataset.level) === level));
    const data = STAGES[level];
    const cleared = saveData.clearedStages.includes(level);
    if (stageNotice) stageNotice.textContent = `${data.subtitle}${cleared ? " · REPLAY MODE" : ""}`;

    const briefTitle = document.getElementById("stageBriefTitle");
    if (briefTitle) briefTitle.textContent = `STAGE ${String(level).padStart(2, "0")} · ${data.title}`;

    const tagsEl = document.getElementById("stageBriefTags");
    if (tagsEl) {
        tagsEl.innerHTML = (data.tags || []).map(tag =>
            `<span class="brief-tag${tag.hazard ? " is-hazard" : ""}">${tag.text}</span>`
        ).join("");
    }

    const enemyList = document.getElementById("stageEnemyList");
    if (enemyList) {
        enemyList.innerHTML = data.ai.map(aiId => {
            const cfg = getBallConfig(aiId);
            const hp = Math.round(cfg.hp * (level === 5 ? 1.2 : 1));
            return `
                <div class="enemy-chip">
                    <span class="enemy-chip-orb">${createOrbVisualHTML(cfg.id)}</span>
                    <span class="enemy-chip-copy">
                        <strong>${cfg.name.replace(" Ball", "")}</strong>
                        <small>${hp} HP · ${cfg.role}</small>
                    </span>
                </div>
            `;
        }).join("");
    }

    const rewardFirst = document.getElementById("stageRewardFirst");
    const rewardReplay = document.getElementById("stageRewardReplay");
    if (rewardFirst) rewardFirst.textContent = `+${data.reward} GOLD`;
    if (rewardReplay) rewardReplay.textContent = `+${data.replay} GOLD`;
}

document.getElementById("startBtn").addEventListener("click", () => { sfxEngine.play("buttonClick"); showScreen("storyMenu"); });
document.getElementById("shopBtn").addEventListener("click", () => { sfxEngine.play("buttonClick"); inspectedBallId = saveData.equipped; renderShop(); showScreen("shopMenu"); });
document.getElementById("settingsBtn").addEventListener("click", () => { sfxEngine.play("buttonClick"); showScreen("settingsMenu"); });
document.getElementById("exitBtn").addEventListener("click", () => { sfxEngine.play("buttonClick"); document.getElementById("exitModal").classList.remove("hidden"); });
document.getElementById("closeModalBtn").addEventListener("click", () => { sfxEngine.play("buttonClick"); document.getElementById("exitModal").classList.add("hidden"); });
document.getElementById("storyBackBtn").addEventListener("click", () => { sfxEngine.play("buttonClick"); showScreen("mainMenu"); });
document.getElementById("settingsBackBtn").addEventListener("click", () => { sfxEngine.play("buttonClick"); showScreen("mainMenu"); });
document.getElementById("shopBackBtn").addEventListener("click", () => { sfxEngine.play("buttonClick"); showScreen("mainMenu"); });

const menuGoldBtn = document.getElementById("menuGoldBtn");
const menuQuickShopBtn = document.getElementById("menuQuickShopBtn");
const menuQuickPlayBtn = document.getElementById("menuQuickPlayBtn");
const storyEquippedBtn = document.getElementById("storyEquippedBtn");

[menuGoldBtn, menuQuickShopBtn, storyEquippedBtn].forEach(btn => {
    if (!btn) return;
    btn.addEventListener("click", () => {
        sfxEngine.play("buttonClick");
        inspectedBallId = saveData.equipped;
        renderShop();
        showScreen("shopMenu");
    });
});

if (menuQuickPlayBtn) {
    menuQuickPlayBtn.addEventListener("click", () => {
        sfxEngine.play("buttonConfirm");
        const nextStage = getNextTargetStage();
        updateStageSelection(nextStage);
        startStage(nextStage);
    });
}

stageCards.forEach(card => {
    card.addEventListener("click", () => {
        if (card.disabled) return;
        sfxEngine.play("buttonClick");
        updateStageSelection(Number(card.dataset.level));
    });
});
playStageBtn.addEventListener("click", () => { sfxEngine.play("buttonConfirm"); startStage(selectedLevel); });

/* =========================================================
   5. SETTINGS
========================================================= */
function getSavedVolume(key, fallback) {
    const raw = safeGetStorage(key);
    if (raw === null) return fallback;
    const value = Number(raw);
    return Number.isFinite(value) ? clamp(value, 0, 100) : fallback;
}
const musicSlider = document.getElementById("musicSlider");
const sfxSlider = document.getElementById("sfxSlider");
const musicValue = document.getElementById("musicValue");
const sfxValue = document.getElementById("sfxValue");
const musicMuteBtn = document.getElementById("musicMuteBtn");
const sfxMuteBtn = document.getElementById("sfxMuteBtn");
const testSfxBtn = document.getElementById("testSfxBtn");

const pauseMusicSlider = document.getElementById("pauseMusicSlider");
const pauseSfxSlider = document.getElementById("pauseSfxSlider");
const pauseMusicValue = document.getElementById("pauseMusicValue");
const pauseSfxValue = document.getElementById("pauseSfxValue");
const pauseMusicMuteBtn = document.getElementById("pauseMusicMuteBtn");
const pauseSfxMuteBtn = document.getElementById("pauseSfxMuteBtn");
const pauseTestHitBtn = document.getElementById("pauseTestHitBtn");

let lastNonZeroMusic = getSavedVolume("orbclashMusic", 70) || 70;
let lastNonZeroSfx = getSavedVolume("orbclashSFX", 80) || 80;

function syncMuteButton(btn, volume) {
    if (!btn) return;
    const muted = Number(volume) <= 0;
    btn.classList.toggle("is-muted", muted);
    const useEl = btn.querySelector("use");
    if (useEl) useEl.setAttribute("href", muted ? "#ic-mute" : "#ic-volume");
}

function applyMusicVolume(rawVal, previewFull = false) {
    const val = clamp(Math.round(Number(rawVal) || 0), 0, 100);
    if (val > 0) lastNonZeroMusic = val;
    [musicSlider, pauseMusicSlider].forEach(slider => {
        if (!slider) return;
        slider.value = val;
        slider.style.setProperty("--slider-pct", `${val}%`);
    });
    [musicValue, pauseMusicValue].forEach(el => { if (el) el.textContent = `${val}%`; });
    [musicMuteBtn, pauseMusicMuteBtn].forEach(btn => syncMuteButton(btn, val));
    safeSetStorage("orbclashMusic", val);
    if (previewFull) musicEngine.setDucked(false);
    musicEngine.setVolume(val);
}

function applySfxVolume(rawVal) {
    const val = clamp(Math.round(Number(rawVal) || 0), 0, 100);
    if (val > 0) lastNonZeroSfx = val;
    [sfxSlider, pauseSfxSlider].forEach(slider => {
        if (!slider) return;
        slider.value = val;
        slider.style.setProperty("--slider-pct", `${val}%`);
    });
    [sfxValue, pauseSfxValue].forEach(el => { if (el) el.textContent = `${val}%`; });
    [sfxMuteBtn, pauseSfxMuteBtn].forEach(btn => syncMuteButton(btn, val));
    safeSetStorage("orbclashSFX", val);
    sfxEngine.setVolume(val);
}

function updateMusic() { applyMusicVolume(musicSlider.value, false); }
function updateSFX() { applySfxVolume(sfxSlider.value); }

musicSlider.addEventListener("input", updateMusic);
sfxSlider.addEventListener("input", updateSFX);
if (pauseMusicSlider) pauseMusicSlider.addEventListener("input", () => applyMusicVolume(pauseMusicSlider.value, true));
if (pauseSfxSlider) pauseSfxSlider.addEventListener("input", () => applySfxVolume(pauseSfxSlider.value));

[musicMuteBtn, pauseMusicMuteBtn].forEach(btn => {
    if (!btn) return;
    btn.addEventListener("click", () => {
        const nextVal = Number(musicSlider.value) > 0 ? 0 : lastNonZeroMusic;
        applyMusicVolume(nextVal, btn === pauseMusicMuteBtn);
        sfxEngine.play("buttonClick");
    });
});
[sfxMuteBtn, pauseSfxMuteBtn].forEach(btn => {
    if (!btn) return;
    btn.addEventListener("click", () => {
        const nextVal = Number(sfxSlider.value) > 0 ? 0 : lastNonZeroSfx;
        applySfxVolume(nextVal);
        if (nextVal > 0) sfxEngine.play("buttonClick");
    });
});
if (testSfxBtn) {
    testSfxBtn.addEventListener("click", () => {
        sfxEngine.play("ballClash", { volume: 0.95, rate: 1.0 });
        sfxEngine.play("hitImpact", { heavy: true, intensity: 0.85, playerHit: false });
        shopToast(`Efek suara diuji pada volume ${sfxSlider.value}%.`);
    });
}
if (pauseTestHitBtn) {
    pauseTestHitBtn.addEventListener("click", () => {
        sfxEngine.play("ballClash", { volume: 1.05, rate: 0.96 });
        sfxEngine.play("hitImpact", { heavy: true, clashWin: false, intensity: 0.92, playerHit: true });
        shopToast(`SFX Tabrakan diuji (${sfxSlider.value}%).`);
    });
}

applyMusicVolume(getSavedVolume("orbclashMusic", 70), false);
applySfxVolume(getSavedVolume("orbclashSFX", 80));

/* =========================================================
   6. MENU BACKGROUND ANIMATION — ORBITAL ARENA DECK
========================================================= */
const menuShards = Array.from({ length: 18 }, (_, i) => ({
    x: randomBetween(40, WIDTH - 40),
    y: randomBetween(40, HEIGHT - 40),
    size: randomBetween(4, 9),
    vy: randomBetween(-14, -5),
    vx: randomBetween(-6, 6),
    angle: randomBetween(0, Math.PI * 2),
    spin: randomBetween(-0.8, 0.8),
    side: i % 2 === 0 ? "blue" : "orange",
    alpha: randomBetween(0.22, 0.52)
}));
let menuBgTime = 0;

function traceChamferRect(ctx, x, y, w, h, cut) {
    const c = Math.min(cut, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + c, y);
    ctx.lineTo(x + w - c, y);
    ctx.lineTo(x + w, y + c);
    ctx.lineTo(x + w, y + h - c);
    ctx.lineTo(x + w - c, y + h);
    ctx.lineTo(x + c, y + h);
    ctx.lineTo(x, y + h - c);
    ctx.lineTo(x, y + c);
    ctx.closePath();
}

function drawMenuBackground() {
    const base = menuCtx.createLinearGradient(0, 0, WIDTH, HEIGHT);
    base.addColorStop(0, "#0e1d36");
    base.addColorStop(0.5, "#0b1526");
    base.addColorStop(1, "#131826");
    menuCtx.fillStyle = base;
    menuCtx.fillRect(0, 0, WIDTH, HEIGHT);

    // Split clash atmosphere echoing orbclash-logo.webp (cobalt left, flame right)
    const blueGlow = menuCtx.createRadialGradient(210, 250, 20, 210, 250, 360);
    blueGlow.addColorStop(0, "rgba(42, 157, 244, 0.16)");
    blueGlow.addColorStop(1, "rgba(42, 157, 244, 0)");
    menuCtx.fillStyle = blueGlow;
    menuCtx.fillRect(0, 0, WIDTH, HEIGHT);

    const orangeGlow = menuCtx.createRadialGradient(770, 270, 20, 770, 270, 340);
    orangeGlow.addColorStop(0, "rgba(234, 88, 38, 0.14)");
    orangeGlow.addColorStop(1, "rgba(234, 88, 38, 0)");
    menuCtx.fillStyle = orangeGlow;
    menuCtx.fillRect(0, 0, WIDTH, HEIGHT);

    // Subtle diagonal clash seam
    menuCtx.save();
    menuCtx.strokeStyle = "rgba(135, 169, 209, 0.08)";
    menuCtx.lineWidth = 1.5;
    menuCtx.beginPath();
    menuCtx.moveTo(465, 0);
    menuCtx.lineTo(415, HEIGHT);
    menuCtx.stroke();
    menuCtx.restore();

    // Chamfered architectural perimeter lines
    menuCtx.save();
    traceChamferRect(menuCtx, 18, 18, WIDTH - 36, HEIGHT - 36, 18);
    menuCtx.strokeStyle = "rgba(135, 169, 209, 0.13)";
    menuCtx.lineWidth = 1.25;
    menuCtx.stroke();
    menuCtx.restore();

    // Faint orbital arcs anchored gently behind the right showcase dock
    menuCtx.save();
    menuCtx.translate(680, 270);
    menuCtx.strokeStyle = "rgba(108, 202, 255, 0.09)";
    menuCtx.lineWidth = 1.2;
    menuCtx.beginPath();
    menuCtx.arc(0, 0, 185, 0, Math.PI * 2);
    menuCtx.stroke();
    menuCtx.rotate(menuBgTime * 0.12);
    menuCtx.setLineDash([28, 18]);
    menuCtx.strokeStyle = "rgba(247, 154, 59, 0.12)";
    menuCtx.beginPath();
    menuCtx.arc(0, 0, 228, 0, Math.PI * 2);
    menuCtx.stroke();
    menuCtx.setLineDash([]);
    menuCtx.restore();

    // Drifting faceted crystal shards (matching shards in orbclash-logo.webp)
    menuShards.forEach(s => {
        menuCtx.save();
        menuCtx.translate(s.x, s.y);
        menuCtx.rotate(s.angle);
        menuCtx.globalAlpha = s.alpha;
        menuCtx.fillStyle = s.side === "blue" ? "#6ccaff" : "#f79a3b";
        menuCtx.beginPath();
        menuCtx.moveTo(0, -s.size);
        menuCtx.lineTo(s.size * 0.58, 0);
        menuCtx.lineTo(0, s.size);
        menuCtx.lineTo(-s.size * 0.58, 0);
        menuCtx.closePath();
        menuCtx.fill();
        menuCtx.restore();
    });
}

function updateMenuAnimation(dt) {
    menuBgTime += dt;
    menuShards.forEach(s => {
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.angle += s.spin * dt;
        if (s.y < -15) {
            s.y = HEIGHT + 15;
            s.x = randomBetween(40, WIDTH - 40);
        }
        if (s.x < -15) s.x = WIDTH + 15;
        if (s.x > WIDTH + 15) s.x = -15;
    });
}

/* =========================================================
   7. ARENA, BALLS, AND BATTLE STATE
========================================================= */
const arena = { left: 65, right: 895, top: 140, bottom: 485 };

function createBallSkillState() {
    return {
        cooldowns: { apple: 3, bastion: 6, blaze: 1.0, volt: 0, frost: 0, arcane: 1.4, laser: 0, web: 0 },
        status: { stun: 0, freeze: 0, electric: 0, burn: 0, webbed: 0 },
        skillShield: 0,
        blazeActive: 0,
        blazeHitCooldown: 0,
        greatswordAngle: 0,
        greatswordHitCooldown: 0,
        vampireHitEffect: 0,
        vampireHealEffect: 0,
        webAnchor: null,
        webSegments: 0
    };
}

function createBallHitFeedback(maxHp = 100) {
    return {
        displayHp: maxHp,
        hpHoldTimer: 0,
        hpBarFlash: 0,
        hpBarShake: 0,
        hitFlash: 0,
        shieldFlash: 0,
        squash: 0,
        squashAngle: 0
    };
}

function createBattleVfxState() {
    return {
        hitStop: 0,
        shakeTime: 0,
        shakeDuration: 0.2,
        shakeMag: 0,
        shakeBiasX: 0,
        shakeBiasY: 0,
        arenaFlash: 0,
        arenaFlashColor: "#ffffff",
        impacts: [],
        particles: [],
        floatingTexts: []
    };
}

function makeBall(name, x, y, speed, color) {
    return {
        name, x, y, radius: BALL_RADIUS, vx: 0, vy: 0, speed, color,
        hp: 100, maxHp: 100, ballId: "normal", inventory: { shield: 0, clash: 0, phase: 0 },
        effects: { shield: 0, clash: 0, phase: 0 }, hazardCooldown: 0, bumperCooldown: 0,
        hasClashSpeed: false, isBoss: false,
        // Save velocity so temporary stun/freeze/web traps can resume movement.
        controlLockVelocity: null,
        skillState: createBallSkillState(),
        hitFeedback: createBallHitFeedback(100),
        lastDamageOutcome: { hpDamage: 0, shieldAbsorbed: 0, immuneBlocked: false }
    };
}
const playerBall = makeBall("PLAYER", 260, 310, 300, "#22A9FF");
const aiBall = makeBall("NORMAL AI", 700, 310, 250, "#FF4B62");

const battle = {
    active: false, paused: false, pauseTab: "menu", phase: "aim", aimAngle: 0, aimTimer: 30, elapsed: 0, maxTime: 60,
    suddenDeath: false, collisionCooldown: 0, resultText: "", resultDetail: "", reward: 0,
    stage: 1, round: 1, playerRoundWins: 0, aiRoundWins: 0, rewardGiven: false,
    lastPowerMessage: "", itemSpawnTimer: 4, arenaItems: [], stageObstacles: [],
    skillObjects: { apples: [], webs: [], lasers: [], fireballs: [] },
    vfx: createBattleVfxState(),
    roundResolved: false
};
let pointerIsDown = false;

function applyBallConfig(ball, id, isBoss = false) {
    const config = getBallConfig(id);
    ball.ballId = config.id;
    ball.name = ball === playerBall ? `PLAYER · ${config.name.toUpperCase()}` : `AI · ${config.name.toUpperCase()}`;
    ball.color = config.color;
    ball.maxHp = Math.round(config.hp * (isBoss ? 1.2 : 1));
    ball.hp = ball.maxHp;
    ball.speed = ball === playerBall ? 300 : 250;
    ball.isBoss = isBoss;
    ball.hitFeedback = createBallHitFeedback(ball.maxHp);
    ball.lastDamageOutcome = { hpDamage: 0, shieldAbsorbed: 0, immuneBlocked: false };
}

function getStageAI(stage, round = 1) {
    const options = STAGES[stage].ai;
    // Stage 5 rotates GreatSword / Arcane by boss round. Stages 2-4
    // randomly select from both AI variants listed in the GDD.
    if (stage === 5) return options[(round - 1) % options.length];
    if (options.length === 1) return options[0];
    return options[Math.floor(Math.random() * options.length)];
}

function startStage(stageNumber) {
    if (battle.transitionTimer) clearTimeout(battle.transitionTimer);
    const stage = clamp(Number(stageNumber) || 1, 1, 5);
    if (stage > 1 && !saveData.clearedStages.includes(stage - 1)) {
        shopToast("Selesaikan stage sebelumnya terlebih dahulu.");
        return;
    }
    battle.stage = stage;
    battle.round = 1;
    battle.playerRoundWins = 0;
    battle.aiRoundWins = 0;
    battle.rewardGiven = false;
    battle.reward = 0;
    battle.active = true;
    setBattlePaused(false, "menu", { silent: true });
    hideBattleResultOverlay();
    startBattleRound();
    showScreen("gameplayMenu");
}

function startBattleRound() {
    setBattlePaused(false, "menu", { silent: true });
    hideBattleResultOverlay();
    applyBallConfig(playerBall, saveData.equipped, false);
    const aiId = getStageAI(battle.stage, battle.round);
    applyBallConfig(aiBall, aiId, battle.stage === 5);
    playerBall.x = 260; playerBall.y = 310; playerBall.vx = 0; playerBall.vy = 0;
    aiBall.x = 700; aiBall.y = 310; aiBall.vx = 0; aiBall.vy = 0;
    resetBallPowerups(playerBall); resetBallPowerups(aiBall);
    battle.phase = "aim"; battle.aimAngle = 0; battle.aimTimer = 30; battle.lastAimSecond = 30;
    battle.elapsed = 0; battle.suddenDeath = false; battle.collisionCooldown = 0;
    battle.resultText = ""; battle.resultDetail = ""; battle.reward = 0;
    battle.roundResolved = false; battle.arenaItems = []; battle.itemSpawnTimer = 3.5;
    battle.skillObjects = { apples: [], webs: [], lasers: [], fireballs: [] };
    battle.vfx = createBattleVfxState();
    battle.stageObstacles = []; pointerIsDown = false;
    updatePowerupHUD();
}

function resetBallPowerups(ball) {
    ball.inventory = { shield: 0, clash: 0, phase: 0 };
    ball.effects = { shield: 0, clash: 0, phase: 0 };
    ball.hasClashSpeed = false;
    ball.controlLockVelocity = null;
    ball.hazardCooldown = 0;
    ball.bumperCooldown = 0;
    ball.skillState = createBallSkillState();
    ball.hitFeedback = createBallHitFeedback(ball.maxHp);
    ball.lastDamageOutcome = { hpDamage: 0, shieldAbsorbed: 0, immuneBlocked: false };
}

/* =========================================================
   8. STAGE OBSTACLES: WALLS, BUMPERS, SPIKES
========================================================= */
function getStageGeometry() {
    const t = battle.elapsed;
    const walls = [];
    const bumpers = [];
    const spikes = [];

    if (battle.stage === 2) {
        walls.push({ x: 455, y: 220, w: 32, h: 115 });
        walls.push({ x: 290, y: 365, w: 110, h: 22 });
    }
    if (battle.stage === 3) {
        walls.push({ x: 440, y: 285, w: 28, h: 95 });
        bumpers.push({ x: 355, y: 245, r: 18 }, { x: 610, y: 375, r: 18 }, { x: 660, y: 220, r: 18 });
        spikes.push({ x: 150, y: 185, r: 16 }, { x: 810, y: 440, r: 16 });
    }
    if (battle.stage === 4) {
        walls.push({ x: 450 + Math.sin(t * 1.2) * 85, y: 250, w: 28, h: 130 });
        walls.push({ x: 270, y: 335 + Math.sin(t * .9) * 35, w: 115, h: 22 });
        bumpers.push({ x: 350, y: 205, r: 17 }, { x: 600, y: 270, r: 17 }, { x: 680, y: 405, r: 17 });
        if ((Math.floor(t / 4) % 2) === 0) spikes.push({ x: 140, y: 190, r: 16 }, { x: 820, y: 430, r: 16 }, { x: 500, y: 430, r: 16 });
    }
    if (battle.stage === 5) {
        walls.push({ x: 455, y: 225, w: 30, h: 115 }, { x: 300, y: 365, w: 115, h: 22 }, { x: 565, y: 170, w: 90, h: 20 });
        bumpers.push({ x: 350, y: 225, r: 18 }, { x: 580, y: 275, r: 18 }, { x: 650, y: 405, r: 18 }, { x: 760, y: 250, r: 18 });
        spikes.push({ x: 130, y: 190, r: 16 }, { x: 830, y: 435, r: 16 }, { x: 500, y: 440, r: 16 });
    }
    return { walls, bumpers, spikes };
}

function drawStageObstacles() {
    const geometry = getStageGeometry();
    // Armored Chamfered Steel Walls
    geometry.walls.forEach(wall => {
        battleCtx.save();
        const wallGrad = battleCtx.createLinearGradient(wall.x, wall.y, wall.x, wall.y + wall.h);
        wallGrad.addColorStop(0, "#4c6d96");
        wallGrad.addColorStop(0.35, "#2a4364");
        wallGrad.addColorStop(1, "#192a42");
        traceChamferRect(battleCtx, wall.x, wall.y, wall.w, wall.h, 5);
        battleCtx.fillStyle = wallGrad;
        battleCtx.fill();
        battleCtx.strokeStyle = "#8ab0db";
        battleCtx.lineWidth = 1.6;
        battleCtx.stroke();

        // Recessed inner armor seam
        if (wall.w > 12 && wall.h > 12) {
            traceChamferRect(battleCtx, wall.x + 4, wall.y + 4, wall.w - 8, wall.h - 8, 2);
            battleCtx.strokeStyle = "rgba(184, 224, 240, 0.28)";
            battleCtx.lineWidth = 1;
            battleCtx.stroke();
        }
        battleCtx.restore();
    });
    // Metallic Ring Bumpers
    geometry.bumpers.forEach(b => {
        battleCtx.save();
        battleCtx.beginPath();
        battleCtx.arc(b.x, b.y, b.r + 2, 0, Math.PI * 2);
        battleCtx.fillStyle = "#263b57";
        battleCtx.fill();
        battleCtx.strokeStyle = "#8eb2db";
        battleCtx.lineWidth = 1.5;
        battleCtx.stroke();

        const g = battleCtx.createRadialGradient(b.x - 4, b.y - 5, 2, b.x, b.y, b.r - 2);
        g.addColorStop(0, "#fff8be");
        g.addColorStop(0.45, "#e4dc6c");
        g.addColorStop(1, "#9a8f28");
        battleCtx.fillStyle = g;
        battleCtx.beginPath();
        battleCtx.arc(b.x, b.y, b.r - 2.5, 0, Math.PI * 2);
        battleCtx.fill();
        battleCtx.strokeStyle = "#f7f3b5";
        battleCtx.lineWidth = 1.4;
        battleCtx.stroke();
        battleCtx.restore();
    });
    // Faceted Crimson-Orange Spikes
    geometry.spikes.forEach(s => {
        battleCtx.save();
        battleCtx.translate(s.x, s.y);
        // Base hazard ring
        battleCtx.beginPath();
        battleCtx.arc(0, 2, s.r * 0.72, 0, Math.PI * 2);
        battleCtx.fillStyle = "rgba(223, 77, 58, 0.16)";
        battleCtx.fill();

        // Left facet (bright)
        battleCtx.beginPath();
        battleCtx.moveTo(0, -s.r);
        battleCtx.lineTo(0, s.r * 0.88);
        battleCtx.lineTo(-s.r * 0.92, s.r * 0.88);
        battleCtx.closePath();
        battleCtx.fillStyle = "#ef6654";
        battleCtx.fill();

        // Right facet (shaded)
        battleCtx.beginPath();
        battleCtx.moveTo(0, -s.r);
        battleCtx.lineTo(s.r * 0.92, s.r * 0.88);
        battleCtx.lineTo(0, s.r * 0.88);
        battleCtx.closePath();
        battleCtx.fillStyle = "#b92f20";
        battleCtx.fill();

        battleCtx.beginPath();
        battleCtx.moveTo(0, -s.r);
        battleCtx.lineTo(s.r * 0.92, s.r * 0.88);
        battleCtx.lineTo(-s.r * 0.92, s.r * 0.88);
        battleCtx.closePath();
        battleCtx.strokeStyle = "#ffc2b8";
        battleCtx.lineWidth = 1.4;
        battleCtx.stroke();
        battleCtx.restore();
    });
}

function resolveWallCollision(ball, wall) {
    const closestX = clamp(ball.x, wall.x, wall.x + wall.w);
    const closestY = clamp(ball.y, wall.y, wall.y + wall.h);
    let dx = ball.x - closestX;
    let dy = ball.y - closestY;
    let distance = Math.hypot(dx, dy);
    if (distance >= ball.radius) return false;

    const oldX = ball.x;
    const oldY = ball.y;
    if (distance === 0) {
        const left = Math.abs(ball.x - wall.x);
        const right = Math.abs(wall.x + wall.w - ball.x);
        const top = Math.abs(ball.y - wall.y);
        const bottom = Math.abs(wall.y + wall.h - ball.y);
        const min = Math.min(left, right, top, bottom);
        if (min === left) { dx = -1; dy = 0; distance = 1; }
        else if (min === right) { dx = 1; dy = 0; distance = 1; }
        else if (min === top) { dx = 0; dy = -1; distance = 1; }
        else { dx = 0; dy = 1; distance = 1; }
    }
    const nx = dx / distance;
    const ny = dy / distance;
    const overlap = ball.radius - distance;
    ball.x += nx * overlap;
    ball.y += ny * overlap;
    const velocityNormal = ball.vx * nx + ball.vy * ny;
    if (velocityNormal < 0) {
        ball.vx -= 2 * velocityNormal * nx;
        ball.vy -= 2 * velocityNormal * ny;
        sfxEngine.play("wallBounce", { speed: Math.hypot(ball.vx, ball.vy) });
        recordBallWallBounce(ball, oldX, oldY, ball.x, ball.y);
    }
    return true;
}

function resolveBumperCollision(ball, bumper) {
    if (ball.bumperCooldown > 0) return;
    const dx = ball.x - bumper.x;
    const dy = ball.y - bumper.y;
    const distance = Math.hypot(dx, dy) || 0.001;
    const minDistance = ball.radius + bumper.r;
    if (distance >= minDistance) return;
    const nx = dx / distance; const ny = dy / distance;
    ball.x = bumper.x + nx * minDistance;
    ball.y = bumper.y + ny * minDistance;
    const speed = Math.max(220, Math.hypot(ball.vx, ball.vy));
    ball.vx = nx * speed * 1.18;
    ball.vy = ny * speed * 1.18;
    ball.bumperCooldown = 0.35;
    sfxEngine.play("bumperBoing");
    spawnImpactShards(bumper.x + nx * bumper.r, bumper.y + ny * bumper.r, nx, ny, {
        count: 6,
        colors: ["#fff8be", "#e4dc6c", "#f79a3b"],
        speedMin: 90,
        speedMax: 210
    });
    if (ball.hitFeedback) {
        ball.hitFeedback.squash = Math.max(ball.hitFeedback.squash, 0.22);
        ball.hitFeedback.squashAngle = Math.atan2(ny, nx);
    }
}

function resolveSpikeCollision(ball, spike) {
    if (ball.hazardCooldown > 0) return;
    if (Math.hypot(ball.x - spike.x, ball.y - spike.y) < ball.radius + spike.r * .55) {
        const blocked = hasDamageImmunity(ball);
        const damageTaken = applyDamage(ball, Math.round(randomBetween(8, 12)), "hazard");
        // Keep the contact cooldown even while protected so the spike does not retrigger every frame.
        ball.hazardCooldown = 0.8;
        sfxEngine.play(blocked ? "shield" : "spikeHit");

        if (ball === playerBall) {
            if (blocked) shopToast("DAMAGE SPIKE DIBLOKIR OLEH KEBAL / PHASE!");
            else shopToast(`PLAYER TERKENA SPIKE! -${damageTaken} HP`);
        }
        if (damageTaken > 0) checkBattleResult();
    }
}

/* =========================================================
   8A. UNIQUE SKILL BALL MECHANICS
   All skills run for both Player and Enemy AI.
========================================================= */
function healBall(ball, amount) {
    if (!ball || amount <= 0) return 0;
    const before = ball.hp;
    ball.hp = Math.min(ball.maxHp, ball.hp + amount);
    const healed = ball.hp - before;
    if (ball.hitFeedback && ball.hp > ball.hitFeedback.displayHp) {
        ball.hitFeedback.displayHp = ball.hp;
    }
    if (healed >= 1) {
        spawnFloatingText(ball.x, ball.y - ball.radius - 10, `+${Math.round(healed)}`, {
            color: "#7ef0a1",
            size: 14,
            vy: -52
        });
    }
    return healed;
}

function isBallMovementLocked(ball) {
    const status = ball?.skillState?.status;
    return !!status && (status.stun > 0 || status.freeze > 0 || status.webbed > 0);
}

function applyBallStatus(target, statusName, duration) {
    if (!target || !target.skillState || hasDamageImmunity(target)) return false;

    const stopsMovement = statusName === "stun" || statusName === "freeze" || statusName === "webbed";
    // Capture the original velocity before the first control effect. If another
    // control effect overlaps, keep the original velocity instead of saving 0.
    if (stopsMovement && !isBallMovementLocked(target) && !target.controlLockVelocity) {
        target.controlLockVelocity = { vx: target.vx, vy: target.vy };
    }

    target.skillState.status[statusName] = Math.max(target.skillState.status[statusName] || 0, duration);
    return true;
}

function syncBallMovementLock(ball) {
    if (isBallMovementLocked(ball)) {
        if (!ball.controlLockVelocity) {
            ball.controlLockVelocity = { vx: ball.vx, vy: ball.vy };
        }
        ball.vx = 0;
        ball.vy = 0;
        return true;
    }

    // Restore movement automatically after stun, freeze, or webbed expires.
    if (ball.controlLockVelocity) {
        ball.vx = ball.controlLockVelocity.vx;
        ball.vy = ball.controlLockVelocity.vy;
        ball.controlLockVelocity = null;
    }
    return false;
}

function pointToSegmentDistance(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lengthSq = dx * dx + dy * dy;
    if (lengthSq <= 0.0001) return Math.hypot(px - x1, py - y1);
    const t = clamp(((px - x1) * dx + (py - y1) * dy) / lengthSq, 0, 1);
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function recordBallWallBounce(ball, fromX, fromY, hitX, hitY) {
    if (!ball || !ball.skillState) return;
    const state = ball.skillState;

    // LASER BALL: leaves a damaging beam trail each time it ricochets from a wall.
    if (ball.ballId === "laser" && state.cooldowns.laser <= 0) {
        // A wall ricochet projects a transverse beam across the arena, not just a tiny trail segment.
        const traveledHorizontally = Math.abs(hitX - fromX) >= Math.abs(hitY - fromY);
        const beam = traveledHorizontally
            ? { x1: hitX, y1: arena.top + 12, x2: hitX, y2: arena.bottom - 12 }
            : { x1: arena.left + 12, y1: hitY, x2: arena.right - 12, y2: hitY };
        battle.skillObjects.lasers.push({
            ...beam, owner: ball, life: 2.5, hit: false
        });
        state.cooldowns.laser = 0.22;
        sfxEngine.play("laser", { volume: 0.78 });
    }

    // WEB BALL: two consecutive wall bounces connect into a temporary trap line.
    if (ball.ballId === "web" && state.cooldowns.web <= 0) {
        if (!state.webAnchor) {
            state.webAnchor = { x: hitX, y: hitY };
            state.webSegments = 0;
        } else {
            battle.skillObjects.webs.push({
                x1: state.webAnchor.x, y1: state.webAnchor.y,
                x2: hitX, y2: hitY,
                owner: ball, life: 3, triggered: false
            });
            sfxEngine.play("webTrap");
            state.webAnchor = { x: hitX, y: hitY };
            state.webSegments++;
            if (state.webSegments >= 2) {
                state.webAnchor = null;
                state.webSegments = 0;
                state.cooldowns.web = 3;
            }
        }
    }
}

function randomSafeSkillPoint(radius = 22) {
    const geometry = getStageGeometry();
    const apples = battle.skillObjects.apples || [];

    const isSafe = point => {
        if (point.x < arena.left + radius + 8 || point.x > arena.right - radius - 8 ||
            point.y < arena.top + radius + 8 || point.y > arena.bottom - radius - 8) return false;

        const insideWall = geometry.walls.some(w =>
            point.x > w.x - radius - 8 && point.x < w.x + w.w + radius + 8 &&
            point.y > w.y - radius - 8 && point.y < w.y + w.h + radius + 8
        );
        const nearBumper = geometry.bumpers.some(b => Math.hypot(point.x - b.x, point.y - b.y) < b.r + radius + 16);
        const nearSpike = geometry.spikes.some(sp => Math.hypot(point.x - sp.x, point.y - sp.y) < sp.r + radius + 20);
        const nearPlayer = Math.hypot(point.x - playerBall.x, point.y - playerBall.y) < playerBall.radius + radius + 42;
        const nearAI = Math.hypot(point.x - aiBall.x, point.y - aiBall.y) < aiBall.radius + radius + 42;
        const nearApple = apples.some(a => Math.hypot(point.x - a.x, point.y - a.y) < radius + a.radius + 24);
        const nearPowerUp = battle.arenaItems.some(item => Math.hypot(point.x - item.x, point.y - item.y) < radius + item.radius + 20);
        return !insideWall && !nearBumper && !nearSpike && !nearPlayer && !nearAI && !nearApple && !nearPowerUp;
    };

    // Random attempts first, then a grid scan. Do not use an unsafe center fallback.
    for (let attempt = 0; attempt < 90; attempt++) {
        const point = {
            x: randomBetween(arena.left + radius + 18, arena.right - radius - 18),
            y: randomBetween(arena.top + radius + 18, arena.bottom - radius - 18)
        };
        if (isSafe(point)) return point;
    }

    for (let y = arena.top + radius + 20; y <= arena.bottom - radius - 20; y += 34) {
        for (let x = arena.left + radius + 20; x <= arena.right - radius - 20; x += 38) {
            const point = { x, y };
            if (isSafe(point)) return point;
        }
    }
    return null;
}

function spawnAppleFor(ball) {
    if (!ball || ball.ballId !== "apple" || battle.phase !== "battle") return false;
    // The GDD limits the arena to two active apples at a time.
    if (battle.skillObjects.apples.length >= 2) return false;

    const point = randomSafeSkillPoint(18);
    if (!point) return false;

    battle.skillObjects.apples.push({
        x: point.x,
        y: point.y,
        owner: ball,
        ownerId: ball === playerBall ? "player" : "ai",
        ownerColor: ball === playerBall ? "#6ccaff" : "#f79a3b",
        radius: 15,
        pulse: Math.random() * Math.PI * 2
    });

    if (ball === playerBall) shopToast("APPLE SPAWNED! Ambil apel untuk memulihkan 6 HP.");
    return true;
}

function spawnArcaneFireball(ball) {
    const target = ball === playerBall ? aiBall : playerBall;
    const angle = Math.atan2(target.y - ball.y, target.x - ball.x);
    const speed = 255;
    battle.skillObjects.fireballs.push({
        x: ball.x, y: ball.y,
        vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
        owner: ball, target, speed, damage: 5, life: 4
    });
    sfxEngine.play("arcaneCast");
}

function updateBallSkillStates(dt) {
    [playerBall, aiBall].forEach(ball => {
        const state = ball.skillState;
        if (!state) return;

        Object.keys(state.cooldowns).forEach(key => {
            state.cooldowns[key] = Math.max(0, state.cooldowns[key] - dt);
        });
        state.blazeHitCooldown = Math.max(0, state.blazeHitCooldown - dt);
        state.greatswordHitCooldown = Math.max(0, state.greatswordHitCooldown - dt);
        state.blazeActive = Math.max(0, state.blazeActive - dt);
        state.vampireHitEffect = Math.max(0, state.vampireHitEffect - dt);
        state.vampireHealEffect = Math.max(0, state.vampireHealEffect - dt);
        state.greatswordAngle = (state.greatswordAngle + dt * 4.8) % (Math.PI * 2);

        // Damage-over-time durations run independently from movement locks.
        // Volt's stun stops movement briefly, while electric damage continues 3s.
        const status = state.status;
        if (status.electric > 0) applyDamage(ball, 3 * dt, "volt-electric");
        if (status.burn > 0) applyDamage(ball, 1 * dt, "blaze-burn");
        if (status.freeze > 0) applyDamage(ball, 1 * dt, "frost-freeze");
        if (status.webbed > 0) applyDamage(ball, 2 * dt, "web-trap");
        Object.keys(status).forEach(key => { status[key] = Math.max(0, status[key] - dt); });

        // APPLE: two active apples maximum; only a successful spawn starts cooldown.
        if (ball.ballId === "apple" && state.cooldowns.apple <= 0 && battle.skillObjects.apples.length < 2) {
            if (spawnAppleFor(ball)) state.cooldowns.apple = 3;
        }

        // BASTION: refresh a 15-damage shield every six seconds.
        if (ball.ballId === "bastion" && state.cooldowns.bastion <= 0) {
            state.skillShield = 15;
            state.cooldowns.bastion = 6;
            sfxEngine.play("shield");
            if (ball === playerBall) shopToast("BASTION: IRON BULWARK +15 SHIELD!");
        }

        // BLAZE: four seconds active, then three seconds cooldown.
        if (ball.ballId === "blaze" && state.blazeActive <= 0 && state.cooldowns.blaze <= 0) {
            state.blazeActive = 4;
            state.cooldowns.blaze = 7;
            sfxEngine.play("blazeBurst");
        }

        // ARCANE STAFF: homing fireball every three seconds.
        if (ball.ballId === "arcane" && state.cooldowns.arcane <= 0) {
            spawnArcaneFireball(ball);
            state.cooldowns.arcane = 3;
        }
    });
}

function updateApplePickups(dt) {
    // Apples remain available until collected or the round is reset. The GDD
    // specifies a 3-second spawn cooldown and max 2 active apples, not an expiry.
    battle.skillObjects.apples.forEach(apple => { apple.pulse += dt * 4; });

    for (let i = battle.skillObjects.apples.length - 1; i >= 0; i--) {
        const apple = battle.skillObjects.apples[i];
        const contacts = [playerBall, aiBall]
            .map(ball => ({ ball, distance: Math.hypot(ball.x - apple.x, ball.y - apple.y) }))
            .filter(hit => hit.distance <= hit.ball.radius + apple.radius);
        if (!contacts.length) continue;

        // Whichever ball is closest collects the apple. On an exact tie, the
        // apple's owner gets priority instead of always favoring Player order.
        contacts.sort((a, b) => a.distance - b.distance);
        let collector = contacts[0].ball;
        if (contacts.length === 2 && Math.abs(contacts[0].distance - contacts[1].distance) < 1.5) {
            collector = contacts.find(hit => hit.ball === apple.owner)?.ball || collector;
        }

        if (collector === apple.owner) {
            const healed = healBall(collector, 6);
            if (collector === playerBall) {
                shopToast(healed > 0 ? `APPLE: +${healed} HP!` : "APPLE: HP SUDAH PENUH!");
            } else if (apple.owner === playerBall) {
                shopToast("AI MEMAKAN APPLE MILIKMU!");
            }
        } else {
            const dealt = applyDamage(collector, 6, "enemy-apple");
            if (collector === playerBall) {
                shopToast(dealt > 0 ? "APPLE MUSUH! -6 HP" : "APPLE MUSUH DITAHAN SHIELD / KEBAL!");
            } else if (apple.owner === playerBall) {
                shopToast(dealt > 0 ? "AI MENGAMBIL APPLE: -6 HP UNTUK AI!" : "APPLE MILIKMU DITAHAN EFEK DEFENSIF AI!");
            }
        }

        battle.skillObjects.apples.splice(i, 1);
        sfxEngine.play("eatApple");
        checkBattleResult();
        if (battle.phase !== "battle") return;
    }
}

function updateSkillProjectilesAndTraps(dt) {
    // ARCANE FIREBALL homing projectiles.
    battle.skillObjects.fireballs.forEach(projectile => {
        const target = projectile.target;
        if (!target || target.hp <= 0) { projectile.life = 0; return; }
        const angle = Math.atan2(target.y - projectile.y, target.x - projectile.x);
        projectile.vx = Math.cos(angle) * projectile.speed;
        projectile.vy = Math.sin(angle) * projectile.speed;
        projectile.x += projectile.vx * dt;
        projectile.y += projectile.vy * dt;
        projectile.life -= dt;
        if (Math.hypot(target.x - projectile.x, target.y - projectile.y) <= target.radius + 8) {
            const dealt = applyDamage(target, projectile.damage, "arcane-fireball");
            sfxEngine.play("fireball");
            if (target === playerBall) shopToast(dealt > 0 ? "TERKENA HOMING FIREBALL! -5 HP" : "FIREBALL DITAHAN EFEK DEFENSIF!");
            projectile.life = 0;
            checkBattleResult();
        }
    });
    battle.skillObjects.fireballs = battle.skillObjects.fireballs.filter(item => item.life > 0);

    // WEB TRAP: immobilizes and damages the opponent that crosses the web line.
    battle.skillObjects.webs.forEach(web => {
        web.life -= dt;
        if (web.triggered) return;
        const target = web.owner === playerBall ? aiBall : playerBall;
        if (pointToSegmentDistance(target.x, target.y, web.x1, web.y1, web.x2, web.y2) <= target.radius + 5) {
            applyBallStatus(target, "webbed", 1.5);
            web.triggered = true;
            sfxEngine.play("webTrap");
            if (target === playerBall) shopToast("TERJERAT WEB TRAP! STUCK + DAMAGE!");
        }
    });
    battle.skillObjects.webs = battle.skillObjects.webs.filter(item => item.life > 0);

    // LASER BEAM: each wall-bounce trail can damage an enemy once when crossed.
    battle.skillObjects.lasers.forEach(laser => {
        laser.life -= dt;
        if (laser.hit) return;
        const target = laser.owner === playerBall ? aiBall : playerBall;
        if (pointToSegmentDistance(target.x, target.y, laser.x1, laser.y1, laser.x2, laser.y2) <= target.radius + 5) {
            const dealt = applyDamage(target, 5, "laser-beam");
            laser.hit = true;
            sfxEngine.play("laser", { volume: 1.0 });
            if (target === playerBall) shopToast(dealt > 0 ? "TERKENA LASER! -5 HP" : "LASER DITAHAN EFEK DEFENSIF!");
            checkBattleResult();
        }
    });
    battle.skillObjects.lasers = battle.skillObjects.lasers.filter(item => item.life > 0);
}

function updateBlazeAndGreatSwordContacts() {
    [playerBall, aiBall].forEach(ball => {
        const state = ball.skillState;
        const target = ball === playerBall ? aiBall : playerBall;
        const distance = Math.hypot(target.x - ball.x, target.y - ball.y);

        // BLAZE spiral: burns an enemy that enters the rotating fire radius.
        if (ball.ballId === "blaze" && state.blazeActive > 0 && distance <= ball.radius + target.radius + 24 && state.blazeHitCooldown <= 0) {
            applyDamage(target, 4, "blaze-spiral");
            applyBallStatus(target, "burn", 2);
            state.blazeHitCooldown = 0.65;
            sfxEngine.play("blazeBurst");
            if (target === playerBall) shopToast("TERKENA FIRE SPIRAL! -4 HP + BURN!");
            checkBattleResult();
        }

        // GREATSWORD: rotating ring of 8 blades orbits its ball and hits on contact.
        if (ball.ballId === "greatsword" && state.greatswordHitCooldown <= 0) {
            const orbitRadius = ball.radius + 18;
            let swordHit = false;
            for (let i = 0; i < 8; i++) {
                const bladeAngle = state.greatswordAngle + i * (Math.PI / 4);
                const bladeX = ball.x + Math.cos(bladeAngle) * orbitRadius;
                const bladeY = ball.y + Math.sin(bladeAngle) * orbitRadius;
                if (Math.hypot(target.x - bladeX, target.y - bladeY) <= target.radius + 8) {
                    swordHit = true;
                    break;
                }
            }
            if (swordHit) {
                const dealt = applyDamage(target, 5, "greatsword-orbit");
                state.greatswordHitCooldown = 0.7;
                sfxEngine.play("sword");
                if (target === playerBall) shopToast(dealt > 0 ? "TERKENA GREATSWORD! -5 HP" : "PEDANG DITAHAN EFEK DEFENSIF!");
                checkBattleResult();
            }
        }
    });
}

function applyCollisionSkills(ball, target) {
    const state = ball.skillState;
    if (!state) return;

    // VOLT: short stun + 3 electric damage per second for 3 seconds; 3-second cooldown.
    if (ball.ballId === "volt" && state.cooldowns.volt <= 0) {
        applyBallStatus(target, "stun", 0.85);
        applyBallStatus(target, "electric", 3);
        state.cooldowns.volt = 3;
        sfxEngine.play("voltStun");
        if (target === playerBall) shopToast("ELECTRIC STUN! -3 DAMAGE/DETIK!");
    }

    // FROST: freeze for 4.5 seconds (1 DPS). Hitting an already frozen target adds 6 damage.
    if (ball.ballId === "frost" && state.cooldowns.frost <= 0) {
        const wasFrozen = target.skillState.status.freeze > 0;
        if (wasFrozen) applyDamage(target, 6, "frost-shatter");
        applyBallStatus(target, "freeze", 4.5);
        state.cooldowns.frost = 1.0;
        sfxEngine.play("freeze");
        if (target === playerBall) shopToast(wasFrozen ? "FROST SHATTER! BONUS -6 HP!" : "CRYO FREEZE! TARGET MEMBEKU!");
    }
}

function applyVampireLifeDrain(ball, actualDamage) {
    if (ball.ballId !== "vampire" || actualDamage <= 0) return;
    const healed = healBall(ball, actualDamage * 0.5);
    const target = ball === playerBall ? aiBall : playerBall;
    if (ball.skillState) ball.skillState.vampireHealEffect = 0.6;
    if (target?.skillState) target.skillState.vampireHitEffect = 0.6;
    sfxEngine.play("vampireDrain");
    if (healed > 0 && ball === playerBall) shopToast(`CRIMSON LIFE DRAIN: +${healed.toFixed(1)} HP!`);
}

function drawOrientedSegmentSprite(img, x1, y1, x2, y2, thickness, alpha, glowColor) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const length = Math.hypot(dx, dy);
    if (length < 1) return;
    const angle = Math.atan2(dy, dx);
    battleCtx.save();
    battleCtx.globalAlpha = alpha;
    battleCtx.translate((x1 + x2) / 2, (y1 + y2) / 2);
    battleCtx.rotate(angle);
    if (glowColor) {
        battleCtx.shadowColor = glowColor;
        battleCtx.shadowBlur = 14;
    }
    battleCtx.drawImage(img, -length / 2, -thickness / 2, length, thickness);
    battleCtx.restore();
}

function drawSkillObjects() {
    // WEB lines.
    battle.skillObjects.webs.forEach(web => {
        const alpha = Math.max(0.25, web.life / 3);
        const webImg = SKILL_EFFECT_IMAGES.web;
        if (isSpriteReady(webImg)) {
            drawOrientedSegmentSprite(webImg, web.x1, web.y1, web.x2, web.y2, 18, alpha, "#e2e8f0");
        } else {
            battleCtx.save(); battleCtx.globalAlpha = alpha;
            battleCtx.strokeStyle = "#f8fafc"; battleCtx.lineWidth = 3; battleCtx.setLineDash([7, 5]);
            battleCtx.shadowColor = "#e2e8f0"; battleCtx.shadowBlur = 12;
            battleCtx.beginPath(); battleCtx.moveTo(web.x1, web.y1); battleCtx.lineTo(web.x2, web.y2); battleCtx.stroke();
            battleCtx.setLineDash([]); battleCtx.restore();
        }
    });

    // LASER trails.
    battle.skillObjects.lasers.forEach(laser => {
        const alpha = Math.max(0.25, laser.life / 2.5);
        const laserImg = SKILL_EFFECT_IMAGES.laser;
        if (isSpriteReady(laserImg)) {
            drawOrientedSegmentSprite(laserImg, laser.x1, laser.y1, laser.x2, laser.y2, 22, alpha, "#38bdf8");
        } else {
            battleCtx.save(); battleCtx.globalAlpha = alpha;
            battleCtx.strokeStyle = "#fb58df"; battleCtx.lineWidth = 4;
            battleCtx.shadowColor = "#ec4899"; battleCtx.shadowBlur = 15;
            battleCtx.beginPath(); battleCtx.moveTo(laser.x1, laser.y1); battleCtx.lineTo(laser.x2, laser.y2); battleCtx.stroke();
            battleCtx.restore();
        }
    });

    // APPLES: bright, readable pickup with a ring that identifies its owner.
    battle.skillObjects.apples.forEach(apple => {
        const scale = 1 + Math.sin(apple.pulse) * 0.08;
        const appleImg = SKILL_EFFECT_IMAGES.apple;
        battleCtx.save();
        battleCtx.translate(apple.x, apple.y);
        battleCtx.scale(scale, scale);
        battleCtx.shadowColor = apple.ownerColor || "#ef4444";
        battleCtx.shadowBlur = 14;
        battleCtx.strokeStyle = apple.ownerColor || "#38bdf8";
        battleCtx.lineWidth = 2;
        battleCtx.beginPath();
        battleCtx.arc(0, 1, 17, 0, Math.PI * 2);
        battleCtx.stroke();
        if (isSpriteReady(appleImg)) {
            battleCtx.shadowBlur = 8;
            battleCtx.drawImage(appleImg, -19, -20, 38, 38);
        } else {
            battleCtx.fillStyle = "#dc2626";
            battleCtx.beginPath();
            battleCtx.ellipse(-3, 2, 8, 10, -0.25, 0, Math.PI * 2);
            battleCtx.ellipse(4, 2, 8, 10, 0.25, 0, Math.PI * 2);
            battleCtx.fill();
            battleCtx.shadowBlur = 0;
            battleCtx.strokeStyle = "#7c2d12";
            battleCtx.lineWidth = 2;
            battleCtx.beginPath();
            battleCtx.moveTo(0, -7);
            battleCtx.lineTo(2, -13);
            battleCtx.stroke();
            battleCtx.fillStyle = "#4ade80";
            battleCtx.beginPath();
            battleCtx.ellipse(6, -11, 5, 2.5, -0.45, 0, Math.PI * 2);
            battleCtx.fill();
        }
        battleCtx.restore();
    });

    // ARCANE homing fireballs.
    battle.skillObjects.fireballs.forEach(projectile => {
        const fireballImg = SKILL_EFFECT_IMAGES.fireball;
        battleCtx.save();
        if (isSpriteReady(fireballImg)) {
            const angle = Math.atan2(projectile.vy, projectile.vx);
            battleCtx.translate(projectile.x, projectile.y);
            battleCtx.rotate(angle);
            battleCtx.shadowColor = "#f59e0b";
            battleCtx.shadowBlur = 16;
            // Fireball sprite faces right with flame tail on the left; align head over hitbox.
            battleCtx.drawImage(fireballImg, -30, -10, 42, 20);
        } else {
            battleCtx.shadowColor = "#a855f7"; battleCtx.shadowBlur = 18;
            const gradient = battleCtx.createRadialGradient(projectile.x - 2, projectile.y - 2, 1, projectile.x, projectile.y, 9);
            gradient.addColorStop(0, "#fff"); gradient.addColorStop(0.4, "#c084fc"); gradient.addColorStop(1, "#6b21a8");
            battleCtx.fillStyle = gradient; battleCtx.beginPath(); battleCtx.arc(projectile.x, projectile.y, 9, 0, Math.PI * 2); battleCtx.fill();
        }
        battleCtx.restore();
    });
}

/* =========================================================
   9. RANDOM SPAWN POWER-UP + INVENTORY
========================================================= */
function spawnPowerUp() {
    const geometry = getStageGeometry();
    for (let attempt = 0; attempt < 30; attempt++) {
        const point = { x: randomBetween(arena.left + 55, arena.right - 55), y: randomBetween(arena.top + 48, arena.bottom - 48) };
        const blockedByWall = geometry.walls.some(w => point.x > w.x - 28 && point.x < w.x + w.w + 28 && point.y > w.y - 28 && point.y < w.y + w.h + 28);
        const nearBumper = geometry.bumpers.some(b => Math.hypot(point.x - b.x, point.y - b.y) < 52);
        const nearSpike = geometry.spikes.some(s => Math.hypot(point.x - s.x, point.y - s.y) < 55);
        const nearBall = Math.hypot(point.x - playerBall.x, point.y - playerBall.y) < 90 || Math.hypot(point.x - aiBall.x, point.y - aiBall.y) < 90;
        if (blockedByWall || nearBumper || nearSpike || nearBall) continue;
        const id = POWERUP_IDS[Math.floor(Math.random() * POWERUP_IDS.length)];
        battle.arenaItems.push({ id, x: point.x, y: point.y, radius: 17, life: 14, pulse: Math.random() * Math.PI * 2 });
        return;
    }
}

function collectPowerUp(ball, item) {
    if (ball.inventory[item.id] >= MAX_POWERUP_STACK) return false;
    ball.inventory[item.id] += 1;
    sfxEngine.play("powerup", { volume: 0.9 });
    if (ball === playerBall) shopToast(`${POWERUPS[item.id].name} masuk inventori!`);
    return true;
}

function updateAIUsePowerUps() {
    const distance = Math.hypot(aiBall.x - playerBall.x, aiBall.y - playerBall.y);
    const aiSpeed = Math.hypot(aiBall.vx, aiBall.vy);
    const hpRatio = aiBall.hp / Math.max(1, aiBall.maxHp);

    // AI menyimpan item dahulu, lalu menggunakannya ketika situasi menguntungkan.
    if (aiBall.inventory.shield > 0 && aiBall.effects.shield <= 0 && (hpRatio <= 0.55 || distance < 150)) {
        activatePowerUp(aiBall, "shield");
        return;
    }
    if (aiBall.inventory.phase > 0 && aiBall.effects.phase <= 0 && distance < 165 && aiSpeed > 90) {
        activatePowerUp(aiBall, "phase");
        return;
    }
    if (aiBall.inventory.clash > 0 && distance < 300 && aiBall.effects.clash <= 0) {
        activatePowerUp(aiBall, "clash");
    }
}

function updatePowerUpItems(dt) {
    battle.itemSpawnTimer -= dt;
    if (battle.itemSpawnTimer <= 0 && battle.arenaItems.length < 2) {
        spawnPowerUp();
        battle.itemSpawnTimer = randomBetween(10, 14);
    }
    battle.arenaItems.forEach(item => { item.life -= dt; item.pulse += dt * 4; });
    battle.arenaItems = battle.arenaItems.filter(item => item.life > 0);

    for (let i = battle.arenaItems.length - 1; i >= 0; i--) {
        const item = battle.arenaItems[i];
        const dp = Math.hypot(playerBall.x - item.x, playerBall.y - item.y);
        const da = Math.hypot(aiBall.x - item.x, aiBall.y - item.y);
        const pCan = dp <= playerBall.radius + item.radius && playerBall.inventory[item.id] < MAX_POWERUP_STACK;
        const aCan = da <= aiBall.radius + item.radius && aiBall.inventory[item.id] < MAX_POWERUP_STACK;
        if (pCan || aCan) {
            if (pCan && aCan) collectPowerUp(dp <= da ? playerBall : aiBall, item);
            else collectPowerUp(pCan ? playerBall : aiBall, item);
            battle.arenaItems.splice(i, 1);
        }
    }
    updateAIUsePowerUps();
    updatePowerupHUD();
}

function activatePowerUp(ball, id) {
    if (!ball || !POWERUPS[id] || ball.inventory[id] <= 0 || !battle.active || battle.paused || battle.phase !== "battle" || ball.effects[id] > 0) return false;
    ball.inventory[id]--;
    const definition = POWERUPS[id];
    if (id === "clash" && ball.effects.clash <= 0) {
        // If the ball is stunned, boost the saved velocity that will resume later.
        const motion = ball.controlLockVelocity || ball;
        motion.vx *= CLASH_SPEED_FACTOR;
        motion.vy *= CLASH_SPEED_FACTOR;
        ball.hasClashSpeed = true;
    }
    ball.effects[id] = definition.duration;
    sfxEngine.play(id === "shield" ? "shield" : "powerup");
    if (ball === playerBall) shopToast(`${definition.name} AKTIF!`);
    updatePowerupHUD();
    return true;
}

function updateBallEffects(ball, dt) {
    if (!ball) return;
    for (const id of POWERUP_IDS) {
        if (ball.effects[id] > 0) {
            ball.effects[id] = Math.max(0, ball.effects[id] - dt);
            if (id === "clash" && ball.effects[id] === 0 && ball.hasClashSpeed) {
                // Remove the buff from the saved velocity too if control-locked.
                const motion = ball.controlLockVelocity || ball;
                motion.vx /= CLASH_SPEED_FACTOR;
                motion.vy /= CLASH_SPEED_FACTOR;
                ball.hasClashSpeed = false;
            }
        }
    }
    ball.hazardCooldown = Math.max(0, ball.hazardCooldown - dt);
    ball.bumperCooldown = Math.max(0, ball.bumperCooldown - dt);
}

function updatePowerupHUD() {
    POWERUP_IDS.forEach(id => {
        const button = document.querySelector(`[data-power="${id}"]`);
        const count = document.getElementById(`count-${id}`);
        const timer = document.getElementById(`timer-${id}`);
        if (!button || !count || !timer) return;
        count.textContent = playerBall.inventory[id] || 0;
        const remaining = playerBall.effects[id] || 0;
        timer.textContent = remaining > 0 ? `${remaining.toFixed(1)}s` : "READY";
        button.disabled = battle.paused || playerBall.inventory[id] <= 0 || battle.phase !== "battle";
        button.classList.toggle("active", remaining > 0);
    });
}

POWERUP_IDS.forEach((id, index) => {
    document.querySelector(`[data-power="${id}"]`).addEventListener("click", () => activatePowerUp(playerBall, id));
});
window.addEventListener("keydown", event => {
    if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    const isInput = /INPUT|TEXTAREA|SELECT/.test(event.target?.tagName || "");

    if (event.key === "Escape") {
        const exitModal = document.getElementById("exitModal");
        if (exitModal && !exitModal.classList.contains("hidden")) {
            event.preventDefault();
            exitModal.classList.add("hidden");
            sfxEngine.play("buttonClick");
            return;
        }
        if (battle.active && (battle.phase === "aim" || battle.phase === "battle")) {
            event.preventDefault();
            if (battle.paused && battle.pauseTab === "settings") {
                setPauseTab("menu");
                sfxEngine.play("buttonClick");
            } else {
                setBattlePaused(!battle.paused, "menu");
            }
            return;
        }
    }

    if (isInput) return;

    if ((event.key === "p" || event.key === "P") && battle.active && (battle.phase === "aim" || battle.phase === "battle")) {
        event.preventDefault();
        setBattlePaused(!battle.paused, "menu");
        return;
    }

    if (battle.paused) return;
    const map = { "1": "shield", "2": "clash", "3": "phase" };
    if (map[event.key]) { event.preventDefault(); activatePowerUp(playerBall, map[event.key]); }
});

function drawPowerUpItems() {
    battle.arenaItems.forEach(item => {
        const def = POWERUPS[item.id];
        const scale = 1 + Math.sin(item.pulse) * 0.08;
        const r = item.radius + 2;
        battleCtx.save();
        battleCtx.translate(item.x, item.y);
        battleCtx.scale(scale, scale);

        // Octagonal armored pickup casing
        traceChamferRect(battleCtx, -r, -r, r * 2, r * 2, 7);
        battleCtx.fillStyle = "#0e1c32";
        battleCtx.fill();
        battleCtx.strokeStyle = def.color;
        battleCtx.lineWidth = 2.4;
        battleCtx.stroke();

        // Crisp geometric emblem (matches SVG Power-Up HUD)
        battleCtx.fillStyle = def.color;
        battleCtx.strokeStyle = def.color;
        if (item.id === "shield") {
            battleCtx.beginPath();
            battleCtx.moveTo(0, -10);
            battleCtx.lineTo(8.5, -6.5);
            battleCtx.lineTo(7, 3);
            battleCtx.lineTo(0, 10.5);
            battleCtx.lineTo(-7, 3);
            battleCtx.lineTo(-8.5, -6.5);
            battleCtx.closePath();
            battleCtx.fill();
        } else if (item.id === "clash") {
            battleCtx.beginPath();
            battleCtx.moveTo(2, -11);
            battleCtx.lineTo(-7.5, 1);
            battleCtx.lineTo(-1, 1);
            battleCtx.lineTo(-2.5, 11);
            battleCtx.lineTo(7.5, -1);
            battleCtx.lineTo(1, -1);
            battleCtx.closePath();
            battleCtx.fill();
        } else {
            battleCtx.lineWidth = 2;
            battleCtx.beginPath();
            battleCtx.moveTo(0, -10);
            battleCtx.lineTo(9.5, 0);
            battleCtx.lineTo(0, 10);
            battleCtx.lineTo(-9.5, 0);
            battleCtx.closePath();
            battleCtx.stroke();
            battleCtx.beginPath();
            battleCtx.moveTo(0, -5);
            battleCtx.lineTo(5, 0);
            battleCtx.lineTo(0, 5);
            battleCtx.lineTo(-5, 0);
            battleCtx.closePath();
            battleCtx.fill();
        }
        battleCtx.restore();
    });
}

/* =========================================================
   10. AIM, LAUNCH, AND BALL MOVEMENT
========================================================= */
function getCanvasPointer(event) {
    const rect = battleCanvas.getBoundingClientRect();
    return { x: (event.clientX - rect.left) / rect.width * WIDTH, y: (event.clientY - rect.top) / rect.height * HEIGHT };
}
function updateAim(event) {
    if (battle.phase !== "aim") return;
    const pointer = getCanvasPointer(event);
    battle.aimAngle = Math.atan2(pointer.y - playerBall.y, pointer.x - playerBall.x);
}
battleCanvas.addEventListener("pointermove", event => { if (battle.active && !battle.paused && battle.phase === "aim") updateAim(event); });
battleCanvas.addEventListener("pointerdown", event => {
    if (!battle.active || battle.paused || battle.phase !== "aim") return;
    pointerIsDown = true; battleCanvas.setPointerCapture(event.pointerId); updateAim(event);
});
battleCanvas.addEventListener("pointerup", event => {
    if (!pointerIsDown || battle.paused || battle.phase !== "aim") return;
    pointerIsDown = false; updateAim(event); launchBattle();
});
battleCanvas.addEventListener("pointercancel", () => { pointerIsDown = false; });

function launchBattle() {
    if (battle.phase !== "aim") return;
    playerBall.vx = Math.cos(battle.aimAngle) * playerBall.speed;
    playerBall.vy = Math.sin(battle.aimAngle) * playerBall.speed;
    const angle = Math.atan2(playerBall.y - aiBall.y, playerBall.x - aiBall.x) + randomBetween(-0.17, 0.17);
    aiBall.vx = Math.cos(angle) * aiBall.speed;
    aiBall.vy = Math.sin(angle) * aiBall.speed;
    battle.phase = "battle"; battle.elapsed = 0; battle.aimTimer = 0;
    sfxEngine.play("launchWhoosh");
    updatePowerupHUD();
}

function updateBall(ball, dt) {
    const immobilized = syncBallMovementLock(ball);

    if (!immobilized) {
        const oldX = ball.x;
        const oldY = ball.y;
        ball.x += ball.vx * dt;
        ball.y += ball.vy * dt;

        let bounced = false;
        if (ball.x - ball.radius < arena.left) {
            ball.x = arena.left + ball.radius;
            ball.vx = Math.abs(ball.vx);
            bounced = true;
            recordBallWallBounce(ball, oldX, oldY, ball.x, ball.y);
        }
        if (ball.x + ball.radius > arena.right) {
            ball.x = arena.right - ball.radius;
            ball.vx = -Math.abs(ball.vx);
            bounced = true;
            recordBallWallBounce(ball, oldX, oldY, ball.x, ball.y);
        }
        if (ball.y - ball.radius < arena.top) {
            ball.y = arena.top + ball.radius;
            ball.vy = Math.abs(ball.vy);
            bounced = true;
            recordBallWallBounce(ball, oldX, oldY, ball.x, ball.y);
        }
        if (ball.y + ball.radius > arena.bottom) {
            ball.y = arena.bottom - ball.radius;
            ball.vy = -Math.abs(ball.vy);
            bounced = true;
            recordBallWallBounce(ball, oldX, oldY, ball.x, ball.y);
        }
        if (bounced) sfxEngine.play("wallBounce", { speed: Math.hypot(ball.vx, ball.vy) });
    }

    const geometry = getStageGeometry();
    // A control-locked ball stays still. Spikes still damage it unless a
    // separate defensive Power-Up (Kebal / Phase) protects it.
    if (!immobilized) {
        geometry.walls.forEach(wall => resolveWallCollision(ball, wall));
        geometry.bumpers.forEach(bumper => resolveBumperCollision(ball, bumper));
    }
    geometry.spikes.forEach(spike => resolveSpikeCollision(ball, spike));
}

/* =========================================================
   11. COLLISION, DAMAGE RULES, AND COMBAT HIT-FEEDBACK VFX
========================================================= */
function prefersReducedMotion() {
    return typeof window !== "undefined" && !!window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function triggerArenaShake(magnitude, duration = 0.2, biasX = 0, biasY = 0) {
    if (!battle.vfx) return;
    const scale = prefersReducedMotion() ? 0.2 : 1;
    const mag = magnitude * scale;
    if (mag >= battle.vfx.shakeMag || battle.vfx.shakeTime <= 0) {
        battle.vfx.shakeMag = mag;
        battle.vfx.shakeTime = duration;
        battle.vfx.shakeDuration = Math.max(0.05, duration);
        battle.vfx.shakeBiasX = biasX;
        battle.vfx.shakeBiasY = biasY;
    }
}

function spawnFloatingText(x, y, text, options = {}) {
    if (!battle.vfx) return;
    battle.vfx.floatingTexts.push({
        x: clamp(x, arena.left + 26, arena.right - 26),
        y: clamp(y, arena.top + 18, arena.bottom - 14),
        vx: options.vx ?? randomBetween(-22, 22),
        vy: options.vy ?? -74,
        text: String(text),
        color: options.color || "#ffffff",
        stroke: options.stroke || "#07101f",
        size: options.size || 16,
        life: options.life || 0.72,
        maxLife: options.life || 0.72,
        scalePop: options.scalePop || 1.4
    });
    if (battle.vfx.floatingTexts.length > 18) {
        battle.vfx.floatingTexts.shift();
    }
}

function spawnImpactShards(x, y, nx, ny, options = {}) {
    if (!battle.vfx) return;
    const count = options.count || 14;
    const colors = options.colors || ["#ffffff", "#6ccaff", "#2a9df4", "#f79a3b", "#ea5826"];
    const speedMin = options.speedMin || 110;
    const speedMax = options.speedMax || 320;
    const tangentAngle = Math.atan2(ny, nx) + Math.PI / 2;

    for (let i = 0; i < count; i++) {
        const isTangent = i < Math.ceil(count * 0.65);
        const sideSign = i % 2 === 0 ? 1 : -1;
        const baseAngle = isTangent
            ? tangentAngle + (sideSign > 0 ? 0 : Math.PI) + randomBetween(-0.62, 0.62)
            : randomBetween(0, Math.PI * 2);
        const speed = randomBetween(speedMin, speedMax);
        const isDiamond = i % 3 !== 0;
        battle.vfx.particles.push({
            x, y,
            vx: Math.cos(baseAngle) * speed,
            vy: Math.sin(baseAngle) * speed,
            size: isDiamond ? randomBetween(3.5, 7.2) : randomBetween(6, 13),
            type: isDiamond ? "diamond" : "spark",
            color: colors[i % colors.length],
            angle: baseAngle,
            spin: randomBetween(-9, 9),
            life: randomBetween(0.22, 0.44),
            maxLife: 0.44
        });
    }
    if (battle.vfx.particles.length > 96) {
        battle.vfx.particles.splice(0, battle.vfx.particles.length - 96);
    }
}

function spawnClashImpact(x, y, nx, ny, impactSpeed, collisionResult) {
    if (!battle.vfx) return;
    const { damageToPlayer, damageToAI, playerClash, aiClash } = collisionResult;
    const pOut = playerBall.lastDamageOutcome || {};
    const aOut = aiBall.lastDamageOutcome || {};
    const clashDominated = (playerClash && !aiClash) || (aiClash && !playerClash);
    const maxHit = Math.max(damageToPlayer, damageToAI);
    const isHeavy = maxHit >= 14 || clashDominated;
    const anyBlocked = pOut.immuneBlocked || aOut.immuneBlocked || (pOut.shieldAbsorbed > 0 && damageToPlayer === 0) || (aOut.shieldAbsorbed > 0 && damageToAI === 0);
    const intensity = clamp((impactSpeed - 120) / 360 + (isHeavy ? 0.25 : 0), 0.4, 1.0);

    // 1. Crisp Micro Hit-Stop (36ms - 68ms)
    battle.vfx.hitStop = Math.max(battle.vfx.hitStop, 0.036 + intensity * 0.032);

    // 2. Directional Arena Screen Shake
    triggerArenaShake(3.4 + intensity * 5.2, 0.16 + intensity * 0.1, nx, ny);

    // 3. Subtle Arena Rim Flash
    battle.vfx.arenaFlash = 0.14 + intensity * 0.06;
    battle.vfx.arenaFlashColor = clashDominated
        ? "#f2ec96"
        : (anyBlocked && maxHit === 0)
            ? "#8ee0ff"
            : isHeavy
                ? "#ffb074"
                : "#d9efff";

    // 4. Logo-Inspired Starburst + Tangent Slash + Dual Shockwaves
    const impactAngle = Math.atan2(ny, nx);
    battle.vfx.impacts.push({
        x, y,
        angle: impactAngle,
        life: 0.30,
        maxLife: 0.30,
        radius: 56 + intensity * 38,
        starScale: 0.85 + intensity * 0.55,
        accent: clashDominated ? "#e4dc6c" : (anyBlocked && maxHit === 0) ? "#7ad8ff" : "#ffffff",
        heavy: isHeavy
    });
    if (battle.vfx.impacts.length > 8) battle.vfx.impacts.shift();

    // 5. Diamond Shards & Energy Sparks
    const shardColors = clashDominated
        ? ["#ffffff", "#f2ec96", "#e4dc6c", "#f79a3b"]
        : (anyBlocked && maxHit === 0)
            ? ["#ffffff", "#b8e0f0", "#6ccaff", "#2a9df4"]
            : ["#ffffff", "#6ccaff", "#2a9df4", "#f79a3b", "#ea5826"];
    spawnImpactShards(x, y, nx, ny, {
        count: 14 + Math.round(intensity * 10),
        colors: shardColors,
        speedMin: 120 + intensity * 60,
        speedMax: 290 + intensity * 140
    });

    // 6. Directional Squash-and-Stretch on Both Colliding Orbs
    const squashAmount = 0.24 + intensity * 0.14;
    [playerBall, aiBall].forEach(ball => {
        if (!ball.hitFeedback) return;
        ball.hitFeedback.squash = Math.max(ball.hitFeedback.squash, squashAmount);
        ball.hitFeedback.squashAngle = impactAngle;
    });

    // 7. Floating Damage / Block / Clash Callouts
    if (damageToAI > 0) {
        const dmg = Math.round(damageToAI);
        spawnFloatingText(aiBall.x + nx * 12, aiBall.y - aiBall.radius - 10, `-${dmg}`, {
            color: dmg >= 14 ? "#ffe47a" : "#ffb067",
            size: dmg >= 14 ? 20 : 17,
            vx: nx * 38 + randomBetween(-14, 14),
            vy: -88
        });
    } else if (aOut.immuneBlocked || aOut.shieldAbsorbed > 0) {
        spawnFloatingText(aiBall.x + nx * 10, aiBall.y - aiBall.radius - 10,
            aOut.immuneBlocked ? "BLOCKED" : `SHIELD -${Math.round(aOut.shieldAbsorbed)}`,
            { color: "#9be4ff", size: 13, vx: nx * 24, vy: -70 }
        );
    }

    if (damageToPlayer > 0) {
        const dmg = Math.round(damageToPlayer);
        spawnFloatingText(playerBall.x - nx * 12, playerBall.y - playerBall.radius - 10, `-${dmg}`, {
            color: "#ff726b",
            size: dmg >= 14 ? 20 : 17,
            vx: -nx * 38 + randomBetween(-14, 14),
            vy: -88
        });
    } else if (pOut.immuneBlocked || pOut.shieldAbsorbed > 0) {
        spawnFloatingText(playerBall.x - nx * 10, playerBall.y - playerBall.radius - 10,
            pOut.immuneBlocked ? "BLOCKED" : `SHIELD -${Math.round(pOut.shieldAbsorbed)}`,
            { color: "#9be4ff", size: 13, vx: -nx * 24, vy: -70 }
        );
    }

    if (clashDominated) {
        spawnFloatingText(x, y - 22, "CLASH!", {
            color: "#f2ec96",
            size: 18,
            vx: 0,
            vy: -95,
            life: 0.78
        });
    }
}

function spawnDestroyBurst(ball) {
    if (!ball || !battle.vfx) return;
    const isPlayer = ball === playerBall;
    const colors = isPlayer
        ? ["#ffffff", "#6ccaff", "#2a9df4", "#b8e0f0"]
        : ["#ffffff", "#f79a3b", "#ea5826", "#f2ec96"];
    triggerArenaShake(9.5, 0.34, 0, 0);
    battle.vfx.arenaFlash = 0.24;
    battle.vfx.arenaFlashColor = isPlayer ? "#6ccaff" : "#f79a3b";
    battle.vfx.impacts.push({
        x: ball.x, y: ball.y,
        angle: 0,
        life: 0.42,
        maxLife: 0.42,
        radius: 112,
        starScale: 1.55,
        accent: isPlayer ? "#6ccaff" : "#f79a3b",
        heavy: true
    });
    spawnImpactShards(ball.x, ball.y, 1, 0, {
        count: 28,
        colors,
        speedMin: 120,
        speedMax: 390
    });
}

function updateBattleVfx(dt) {
    if (!battle.vfx) return;
    const vfx = battle.vfx;

    vfx.shakeTime = Math.max(0, vfx.shakeTime - dt);
    if (vfx.shakeTime <= 0) vfx.shakeMag = 0;
    vfx.arenaFlash = Math.max(0, vfx.arenaFlash - dt);

    // Update starburst impacts
    for (let i = vfx.impacts.length - 1; i >= 0; i--) {
        vfx.impacts[i].life -= dt;
        if (vfx.impacts[i].life <= 0) vfx.impacts.splice(i, 1);
    }

    // Update diamond shards & sparks
    const drag = Math.pow(0.06, dt);
    for (let i = vfx.particles.length - 1; i >= 0; i--) {
        const p = vfx.particles[i];
        p.life -= dt;
        if (p.life <= 0) { vfx.particles.splice(i, 1); continue; }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vx *= drag;
        p.vy *= drag;
        p.angle += p.spin * dt;
    }

    // Update floating damage callouts
    for (let i = vfx.floatingTexts.length - 1; i >= 0; i--) {
        const ft = vfx.floatingTexts[i];
        ft.life -= dt;
        if (ft.life <= 0) { vfx.floatingTexts.splice(i, 1); continue; }
        ft.x += ft.vx * dt;
        ft.y += ft.vy * dt;
        ft.vy += 170 * dt;
        ft.vx *= Math.pow(0.2, dt);
    }

    // Update per-ball flash, squash-and-stretch, and trailing HP bar
    [playerBall, aiBall].forEach(ball => {
        const fb = ball.hitFeedback;
        if (!fb) return;
        fb.hitFlash = Math.max(0, fb.hitFlash - dt);
        fb.shieldFlash = Math.max(0, fb.shieldFlash - dt);
        fb.hpBarFlash = Math.max(0, fb.hpBarFlash - dt);
        fb.hpBarShake = Math.max(0, fb.hpBarShake - dt);
        fb.squash = Math.max(0, fb.squash - dt * 1.9);

        if (fb.hpHoldTimer > 0) {
            fb.hpHoldTimer = Math.max(0, fb.hpHoldTimer - dt);
        } else if (fb.displayHp > ball.hp) {
            const dropRate = Math.max(55, (fb.displayHp - ball.hp) * 4.8);
            fb.displayHp = Math.max(ball.hp, fb.displayHp - dropRate * dt);
        } else {
            fb.displayHp = ball.hp;
        }
    });
}

function hasDamageImmunity(target) {
    if (!target || !target.effects) return false;
    // KEBAL and PHASE protect their owner from both opponent collisions and arena hazards.
    return target.effects.shield > 0 || target.effects.phase > 0;
}

function applyDamage(target, amount, source = "collision") {
    const isDot = source === "volt-electric" || source === "blaze-burn" || source === "frost-freeze" || source === "web-trap";
    if (!target || amount <= 0) return 0;
    target.lastDamageOutcome = { hpDamage: 0, shieldAbsorbed: 0, immuneBlocked: false };

    if (hasDamageImmunity(target)) {
        target.lastDamageOutcome.immuneBlocked = true;
        if (!isDot && target.hitFeedback) {
            target.hitFeedback.shieldFlash = 0.24;
        }
        if (!isDot && source !== "hazard") {
            sfxEngine.play("shield", { volume: 0.75 });
            sfxEngine.play("shieldBlock");
        }
        if (!isDot && source !== "collision") {
            spawnFloatingText(target.x, target.y - target.radius - 10, "BLOCKED", { color: "#9be4ff", size: 12.5, vy: -64 });
        }
        return 0;
    }

    let remaining = amount;
    let absorbed = 0;
    // BASTION's passive Iron Bulwark absorbs the first 15 incoming damage.
    if (target.skillState && target.skillState.skillShield > 0) {
        absorbed = Math.min(target.skillState.skillShield, remaining);
        target.skillState.skillShield -= absorbed;
        remaining -= absorbed;
        target.lastDamageOutcome.shieldAbsorbed = absorbed;
        if (!isDot && absorbed > 0) {
            sfxEngine.play("shield", { volume: 0.8 });
            sfxEngine.play("shieldBlock");
            if (target.hitFeedback) target.hitFeedback.shieldFlash = 0.22;
        }
    }
    if (remaining <= 0) {
        if (!isDot && source !== "collision" && absorbed > 0) {
            spawnFloatingText(target.x, target.y - target.radius - 10, `SHIELD -${Math.round(absorbed)}`, { color: "#9be4ff", size: 12.5, vy: -64 });
        }
        return 0;
    }

    const before = target.hp;
    target.hp = Math.max(0, target.hp - remaining);
    const dealt = before - target.hp;
    target.lastDamageOutcome.hpDamage = dealt;

    if (dealt > 0 && target.hitFeedback) {
        if (!isDot) {
            target.hitFeedback.hitFlash = 0.17;
            target.hitFeedback.hpBarFlash = 0.24;
            target.hitFeedback.hpBarShake = 0.16;
            target.hitFeedback.hpHoldTimer = 0.22;
            if (source !== "collision") {
                const isPlayer = target === playerBall;
                sfxEngine.play("hitDamage", { heavy: dealt >= 8 });
                spawnFloatingText(target.x, target.y - target.radius - 10, `-${Math.round(dealt)}`, {
                    color: isPlayer ? "#ff726b" : "#ffb067",
                    size: dealt >= 8 ? 16 : 14,
                    vy: -68
                });
                spawnImpactShards(target.x, target.y, 0, -1, {
                    count: 7,
                    colors: isPlayer ? ["#ffffff", "#ff726b", "#ea5826"] : ["#ffffff", "#ffe47a", "#f79a3b"],
                    speedMin: 70,
                    speedMax: 180
                });
                if (source === "hazard" || source === "frost-shatter") {
                    triggerArenaShake(4.2, 0.16);
                }
            }
        } else {
            target.hitFeedback.hpBarFlash = Math.max(target.hitFeedback.hpBarFlash, 0.08);
        }
    }
    return dealt;
}

function resolveCollisionDamage(damage) {
    const playerClash = playerBall.effects.clash > 0;
    const aiClash = aiBall.effects.clash > 0;
    playerBall.lastDamageOutcome = { hpDamage: 0, shieldAbsorbed: 0, immuneBlocked: false };
    aiBall.lastDamageOutcome = { hpDamage: 0, shieldAbsorbed: 0, immuneBlocked: false };
    let damageToPlayer = 0;
    let damageToAI = 0;

    if (playerClash && !aiClash) {
        damageToAI = applyDamage(aiBall, damage, "collision");
    } else if (aiClash && !playerClash) {
        damageToPlayer = applyDamage(playerBall, damage, "collision");
    } else {
        // Normal collision, or both sides boosted: damage is simultaneous.
        damageToPlayer = applyDamage(playerBall, damage, "collision");
        damageToAI = applyDamage(aiBall, damage, "collision");
    }

    // Vampire heals 50% of the real HP damage it inflicts, after shield/immunity.
    applyVampireLifeDrain(playerBall, damageToAI);
    applyVampireLifeDrain(aiBall, damageToPlayer);
    return { damageToPlayer, damageToAI, playerClash, aiClash };
}

function handleBallCollision() {
    const dx = aiBall.x - playerBall.x;
    const dy = aiBall.y - playerBall.y;
    const distance = Math.hypot(dx, dy);
    const minDistance = playerBall.radius + aiBall.radius;
    if (distance >= minDistance || distance === 0) return;

    // PHASE makes the two balls pass through each other: no push and no collision damage.
    if (playerBall.effects.phase > 0 || aiBall.effects.phase > 0) return;

    const nx = dx / distance; const ny = dy / distance;
    const overlap = minDistance - distance;
    playerBall.x -= nx * overlap / 2; playerBall.y -= ny * overlap / 2;
    aiBall.x += nx * overlap / 2; aiBall.y += ny * overlap / 2;

    const relativeVX = aiBall.vx - playerBall.vx;
    const relativeVY = aiBall.vy - playerBall.vy;
    const velocityNormal = relativeVX * nx + relativeVY * ny;
    if (velocityNormal >= 0) return;

    const impactSpeed = Math.abs(velocityNormal);
    const impulse = -velocityNormal;
    playerBall.vx -= impulse * nx; playerBall.vy -= impulse * ny;
    aiBall.vx += impulse * nx; aiBall.vy += impulse * ny;

    const contactX = playerBall.x + nx * playerBall.radius;
    const contactY = playerBall.y + ny * playerBall.radius;

    if (battle.collisionCooldown <= 0) {
        const damage = clamp(Math.round(8 + impactSpeed * .02), 8, 18);
        const collisionResult = resolveCollisionDamage(damage);
        const maxDealt = Math.max(collisionResult.damageToPlayer, collisionResult.damageToAI);
        const clashWin = (collisionResult.playerClash && !collisionResult.aiClash) || (collisionResult.aiClash && !collisionResult.playerClash);
        const heavyHit = maxDealt >= 14 || clashWin;
        const intensity = clamp((impactSpeed - 120) / 360 + (heavyHit ? 0.25 : 0), 0.45, 1.0);
        const pitchRate = clamp(1.1 - intensity * 0.18 + randomBetween(-0.04, 0.04), 0.88, 1.14);

        // Layered collision audio: pitch-varied MP3 clash + instant zero-latency hit punch
        sfxEngine.play("ballClash", { impactSpeed, volume: 0.85 + intensity * 0.25, rate: pitchRate });
        if (maxDealt > 0) {
            sfxEngine.play("hitImpact", {
                heavy: heavyHit,
                clashWin,
                intensity,
                playerHit: collisionResult.damageToPlayer > 0
            });
        } else {
            sfxEngine.play("shieldBlock");
        }

        spawnClashImpact(contactX, contactY, nx, ny, impactSpeed, collisionResult);
        // Both balls touch at the same instant, so both contact skills can trigger.
        applyCollisionSkills(playerBall, aiBall);
        applyCollisionSkills(aiBall, playerBall);
        battle.collisionCooldown = .55;
        checkBattleResult();
    } else {
        // Light ricochet spark & tap sound when colliding inside damage cooldown
        sfxEngine.play("ballTap");
        spawnImpactShards(contactX, contactY, nx, ny, {
            count: 5,
            colors: ["#ffffff", "#b8e0f0"],
            speedMin: 70,
            speedMax: 160
        });
    }
}

/* =========================================================
   12. BATTLE FLOW, RESULTS, AND STAGE 5 BEST-OF-3
========================================================= */
function showBattleResultOverlay() {
    const overlay = document.getElementById("battleResultOverlay");
    if (!overlay) return;
    const card = overlay.querySelector(".result-card");
    const crest = document.getElementById("resultBadge");
    const titleEl = document.getElementById("resultTitle");
    const detailEl = document.getElementById("resultDetail");
    const pName = document.getElementById("resultPlayerName");
    const pHp = document.getElementById("resultPlayerHp");
    const pBar = document.getElementById("resultPlayerBar");
    const aName = document.getElementById("resultAiName");
    const aHp = document.getElementById("resultAiHp");
    const aBar = document.getElementById("resultAiBar");
    const rewardBox = document.getElementById("resultRewardBox");
    const rewardAmt = document.getElementById("resultRewardAmount");
    const trophyNote = document.getElementById("resultTrophyNote");
    const nextBtn = document.getElementById("resultNextStageBtn");

    const isVictory = battle.resultText === "VICTORY!";
    const isDefeat = battle.resultText === "DEFEAT!";
    if (card) {
        card.classList.remove("is-victory", "is-defeat", "is-draw");
        card.classList.add(isVictory ? "is-victory" : isDefeat ? "is-defeat" : "is-draw");
    }
    if (crest) {
        const iconId = isVictory ? "#ic-trophy" : isDefeat ? "#ic-warn" : "#ic-clash";
        crest.innerHTML = `<svg class="ic"><use href="${iconId}"></use></svg>`;
    }
    if (titleEl) titleEl.textContent = battle.resultText || "MATCH ENDED";
    if (detailEl) detailEl.textContent = battle.resultDetail || "";

    const playerHpVal = Math.max(0, Math.ceil(playerBall.hp));
    const aiHpVal = Math.max(0, Math.ceil(aiBall.hp));
    if (pName) pName.textContent = playerBall.name;
    if (pHp) pHp.textContent = `${playerHpVal} / ${playerBall.maxHp} HP`;
    if (pBar) pBar.style.width = `${clamp((playerBall.hp / playerBall.maxHp) * 100, 0, 100)}%`;

    if (aName) aName.textContent = aiBall.name;
    if (aHp) aHp.textContent = `${aiHpVal} / ${aiBall.maxHp} HP`;
    if (aBar) aBar.style.width = `${clamp((aiBall.hp / aiBall.maxHp) * 100, 0, 100)}%`;

    if (rewardBox && rewardAmt) {
        if (battle.reward > 0) {
            rewardBox.classList.remove("hidden");
            rewardAmt.textContent = `+${battle.reward} GOLD`;
            if (trophyNote) trophyNote.classList.toggle("hidden", !(isVictory && battle.stage === 5));
        } else {
            rewardBox.classList.add("hidden");
        }
    }

    if (nextBtn) {
        const canAdvance = isVictory && battle.stage < 5;
        nextBtn.classList.toggle("hidden", !canAdvance);
    }

    overlay.classList.remove("hidden");
}

function hideBattleResultOverlay() {
    const overlay = document.getElementById("battleResultOverlay");
    if (overlay) overlay.classList.add("hidden");
}

function finishBattle(result, detail, reward = 0) {
    if (battle.phase === "result") return;
    setBattlePaused(false, "menu", { silent: true });
    battle.phase = "result"; battle.resultText = result; battle.resultDetail = detail; battle.reward = reward;
    if (result === "VICTORY!") {
        const amount = awardStageWin(battle.stage);
        battle.reward = amount;
        battle.resultDetail += ` Gold +${amount}.`;
        sfxEngine.play("victory");
    } else if (result === "DEFEAT!") {
        sfxEngine.play("defeat");
    }
    battle.active = true;
    updatePowerupHUD();
    showBattleResultOverlay();
}

function scheduleNextBossRound() {
    battle.phase = "round-transition";
    updatePowerupHUD();
    const currentStage = battle.stage;
    const delay = battle.round < 3 ? 850 : 500;
    battle.transitionTimer = setTimeout(() => {
        if (!battle.active || battle.stage !== currentStage) return;
        if (battle.round < 3) {
            battle.round++;
            startBattleRound();
            shopToast(`Boss Match · Round ${battle.round}/3`);
        } else {
            finishBattle("DRAW!", "Boss Match berakhir imbang setelah tiga ronde.");
        }
    }, delay);
}

function resolveRound(playerWon) {
    if (battle.roundResolved) return;
    battle.roundResolved = true;
    if (battle.stage !== 5) {
        if (playerWon) finishBattle("VICTORY!", "Kamu memenangkan stage ini.");
        else finishBattle("DEFEAT!", "AI berhasil mengalahkanmu.");
        return;
    }

    if (playerWon) battle.playerRoundWins++;
    else battle.aiRoundWins++;

    if (battle.playerRoundWins >= 2) {
        finishBattle("VICTORY!", `Boss dikalahkan ${battle.playerRoundWins}-${battle.aiRoundWins}.`);
    } else if (battle.aiRoundWins >= 2) {
        finishBattle("DEFEAT!", `Boss menang ${battle.aiRoundWins}-${battle.playerRoundWins}.`);
    } else if (battle.round < 3) {
        scheduleNextBossRound();
    } else {
        finishBattle(battle.playerRoundWins > battle.aiRoundWins ? "VICTORY!" : "DEFEAT!", `Hasil Boss Match ${battle.playerRoundWins}-${battle.aiRoundWins}.`);
    }
}

function checkBattleResult() {
    if (battle.phase !== "battle") return;
    if (playerBall.hp <= 0 && aiBall.hp <= 0) {
        sfxEngine.play("destroy");
        spawnDestroyBurst(playerBall);
        spawnDestroyBurst(aiBall);
        if (battle.stage === 5) {
            battle.roundResolved = true;
            scheduleNextBossRound();
        } else finishBattle("DRAW!", "Kedua bola kehabisan HP pada tabrakan yang sama.");
    } else if (aiBall.hp <= 0) {
        sfxEngine.play("destroy");
        spawnDestroyBurst(aiBall);
        resolveRound(true);
    } else if (playerBall.hp <= 0) {
        sfxEngine.play("destroy");
        spawnDestroyBurst(playerBall);
        resolveRound(false);
    }
}

function activateSuddenDeath() {
    battle.suddenDeath = true;
    sfxEngine.play("suddenDeath");
    [playerBall, aiBall].forEach(ball => {
        // A temporarily stunned/frozen ball has its velocity stored separately.
        const motion = ball.controlLockVelocity || ball;
        motion.vx *= 1.3;
        motion.vy *= 1.3;
    });
}

function updateBattle(dt) {
    if (!battle.active || battle.paused) return;
    updateBattleVfx(dt);

    if (battle.phase === "aim") {
        battle.aimTimer -= dt;
        const currentSecond = Math.ceil(Math.max(0, battle.aimTimer));
        if (currentSecond < (battle.lastAimSecond ?? 30) && currentSecond > 0) {
            battle.lastAimSecond = currentSecond;
            sfxEngine.play("aimTick", { urgent: currentSecond <= 5 });
        }
        if (battle.aimTimer <= 0) { battle.aimTimer = 0; launchBattle(); }
        return;
    }
    if (battle.phase !== "battle") return;

    // Brief arcade hit-stop freezes physics for 36-68ms on heavy clashes while VFX animate.
    if (battle.vfx && battle.vfx.hitStop > 0) {
        battle.vfx.hitStop = Math.max(0, battle.vfx.hitStop - dt);
        return;
    }

    battle.elapsed += dt;
    if (!battle.suddenDeath && battle.elapsed >= 45) activateSuddenDeath();
    battle.collisionCooldown = Math.max(0, battle.collisionCooldown - dt);
    updateBallEffects(playerBall, dt); updateBallEffects(aiBall, dt);
    updateBallSkillStates(dt);
    checkBattleResult();
    if (battle.phase !== "battle") return;
    updateBall(playerBall, dt);
    if (battle.phase !== "battle") return;
    updateBall(aiBall, dt);
    if (battle.phase !== "battle") return;

    // Resolve pickups, homing projectiles, traps, and contact skills after both
    // balls have moved so collision checks use the positions drawn this frame.
    updateApplePickups(dt);
    updateSkillProjectilesAndTraps(dt);
    updateBlazeAndGreatSwordContacts();
    checkBattleResult();
    if (battle.phase !== "battle") return;

    updatePowerUpItems(dt);
    handleBallCollision();
    checkBattleResult();

    if (battle.phase === "battle" && battle.elapsed >= battle.maxTime) {
        if (playerBall.hp > aiBall.hp) resolveRound(true);
        else if (aiBall.hp > playerBall.hp) resolveRound(false);
        else if (battle.stage === 5) {
            // A draw in a boss round is replayed; it does not award a win to either side.
            battle.roundResolved = true;
            scheduleNextBossRound();
        } else finishBattle("DRAW!", "Waktu habis dengan HP yang sama.");
    }
}

/* =========================================================
   13. CANVAS RENDERING — ARMORED ORBITAL HUD & ARENA
========================================================= */
const FONT_DISPLAY = '"Chakra Petch", "Segoe UI", sans-serif';
const FONT_BODY = '"Exo 2", "Segoe UI", sans-serif';

function drawBattleBackground() {
    const gradient = battleCtx.createLinearGradient(0, 0, 0, HEIGHT);
    gradient.addColorStop(0, "#0e1b30");
    gradient.addColorStop(0.5, "#091322");
    gradient.addColorStop(1, "#070e1a");
    battleCtx.fillStyle = gradient;
    battleCtx.fillRect(0, 0, WIDTH, HEIGHT);

    // Subtle left/right team ambient bounce
    const leftLight = battleCtx.createRadialGradient(140, 290, 20, 140, 290, 320);
    leftLight.addColorStop(0, "rgba(42, 157, 244, 0.08)");
    leftLight.addColorStop(1, "rgba(42, 157, 244, 0)");
    battleCtx.fillStyle = leftLight;
    battleCtx.fillRect(0, 0, WIDTH, HEIGHT);

    const rightLight = battleCtx.createRadialGradient(820, 290, 20, 820, 290, 320);
    rightLight.addColorStop(0, "rgba(234, 88, 38, 0.08)");
    rightLight.addColorStop(1, "rgba(234, 88, 38, 0)");
    battleCtx.fillStyle = rightLight;
    battleCtx.fillRect(0, 0, WIDTH, HEIGHT);

    // Top HUD chassis bar backdrop
    battleCtx.fillStyle = "rgba(8, 16, 30, 0.72)";
    battleCtx.fillRect(0, 0, WIDTH, 130);
    battleCtx.strokeStyle = "rgba(126, 158, 196, 0.2)";
    battleCtx.lineWidth = 1;
    battleCtx.beginPath();
    battleCtx.moveTo(20, 130);
    battleCtx.lineTo(WIDTH - 20, 130);
    battleCtx.stroke();
}

function drawArena() {
    const w = arena.right - arena.left;
    const h = arena.bottom - arena.top;
    const cx = arena.left + w / 2;
    const cy = arena.top + h / 2;

    // Recessed arena floor with subtle radial stadium vignette
    const floorGrad = battleCtx.createRadialGradient(cx, cy, 40, cx, cy, w * 0.62);
    floorGrad.addColorStop(0, "#152742");
    floorGrad.addColorStop(1, STAGES[battle.stage].background || "#0d192b");
    battleCtx.fillStyle = floorGrad;
    battleCtx.fillRect(arena.left, arena.top, w, h);

    // Tactical arena floor markings
    battleCtx.save();
    battleCtx.strokeStyle = "rgba(135, 169, 209, 0.12)";
    battleCtx.lineWidth = 1.25;
    battleCtx.setLineDash([8, 10]);
    battleCtx.beginPath();
    battleCtx.moveTo(cx, arena.top + 12);
    battleCtx.lineTo(cx, arena.bottom - 12);
    battleCtx.stroke();
    battleCtx.setLineDash([]);

    // Center clash circle + inner diamond
    battleCtx.strokeStyle = battle.suddenDeath ? "rgba(234, 88, 38, 0.25)" : "rgba(108, 202, 255, 0.14)";
    battleCtx.lineWidth = 1.5;
    battleCtx.beginPath();
    battleCtx.arc(cx, cy, 56, 0, Math.PI * 2);
    battleCtx.stroke();

    battleCtx.strokeStyle = "rgba(135, 169, 209, 0.1)";
    battleCtx.beginPath();
    battleCtx.moveTo(cx, cy - 22);
    battleCtx.lineTo(cx + 22, cy);
    battleCtx.lineTo(cx, cy + 22);
    battleCtx.lineTo(cx - 22, cy);
    battleCtx.closePath();
    battleCtx.stroke();

    // Inner recessed floor hairline
    battleCtx.strokeStyle = "rgba(135, 169, 209, 0.16)";
    battleCtx.lineWidth = 1;
    battleCtx.strokeRect(arena.left + 8, arena.top + 8, w - 16, h - 16);

    // Armored steel outer arena bezel
    const rimGrad = battleCtx.createLinearGradient(0, arena.top, 0, arena.bottom);
    if (battle.suddenDeath) {
        rimGrad.addColorStop(0, "#ff9e7d");
        rimGrad.addColorStop(0.5, "#df4d3a");
        rimGrad.addColorStop(1, "#ff9e7d");
    } else {
        rimGrad.addColorStop(0, "#8eb2db");
        rimGrad.addColorStop(0.5, "#42648c");
        rimGrad.addColorStop(1, "#6d92bc");
    }
    battleCtx.strokeStyle = rimGrad;
    battleCtx.lineWidth = 4;
    battleCtx.strokeRect(arena.left - 1, arena.top - 1, w + 2, h + 2);

    // Subtle impact rim flash on heavy clashes
    if (battle.vfx && battle.vfx.arenaFlash > 0) {
        const flashAlpha = clamp(battle.vfx.arenaFlash / 0.2, 0, 1);
        battleCtx.save();
        battleCtx.globalAlpha = flashAlpha * 0.45;
        battleCtx.strokeStyle = battle.vfx.arenaFlashColor || "#ffffff";
        battleCtx.lineWidth = 3;
        battleCtx.strokeRect(arena.left + 2, arena.top + 2, w - 4, h - 4);
        battleCtx.restore();
    }

    // Corner metallic clamp accents
    const clampLen = 18;
    battleCtx.strokeStyle = battle.suddenDeath ? "#ffc7b3" : "#b8e0f0";
    battleCtx.lineWidth = 2.5;
    const corners = [
        [arena.left - 2, arena.top - 2, 1, 1],
        [arena.right + 2, arena.top - 2, -1, 1],
        [arena.left - 2, arena.bottom + 2, 1, -1],
        [arena.right + 2, arena.bottom + 2, -1, -1]
    ];
    corners.forEach(([x, y, sx, sy]) => {
        battleCtx.beginPath();
        battleCtx.moveTo(x + sx * clampLen, y);
        battleCtx.lineTo(x, y);
        battleCtx.lineTo(x, y + sy * clampLen);
        battleCtx.stroke();
    });
    battleCtx.restore();
}

function drawHealthBar(x, y, ball, alignRight = false) {
    const width = 264;
    const height = 16;
    const fb = ball.hitFeedback;
    const ratio = clamp(ball.hp / ball.maxHp, 0, 1);
    const displayHp = fb ? Math.max(ball.hp, fb.displayHp) : ball.hp;
    const ghostRatio = clamp(displayHp / ball.maxHp, 0, 1);
    const shield = ball.skillState?.skillShield || 0;
    const shieldRatio = clamp(shield / ball.maxHp, 0, 1);

    // Crisp micro-recoil on the damaged fighter's HP bar
    const barShake = fb && fb.hpBarShake > 0 ? (fb.hpBarShake / 0.16) * 2.8 : 0;
    const shakeOffX = barShake > 0 ? (Math.sin(battle.elapsed * 95) * barShake) : 0;
    const shakeOffY = barShake > 0 ? (Math.cos(battle.elapsed * 80) * barShake * 0.65) : 0;
    const bx = x + shakeOffX;
    const by = y + shakeOffY;

    battleCtx.save();
    // Fighter Name + HP Numeric Readout on one clean row
    battleCtx.font = `700 12px ${FONT_DISPLAY}`;
    battleCtx.fillStyle = "#f2f7ff";
    battleCtx.textAlign = alignRight ? "right" : "left";
    battleCtx.fillText(ball.name, alignRight ? bx + width : bx, by - 8);

    const flashActive = fb && fb.hpBarFlash > 0;
    battleCtx.font = `700 12px ${FONT_DISPLAY}`;
    battleCtx.fillStyle = flashActive ? "#ffffff" : (alignRight ? "#f79a3b" : "#6ccaff");
    battleCtx.textAlign = alignRight ? "left" : "right";
    battleCtx.fillText(`${Math.ceil(ball.hp)} / ${ball.maxHp}`, alignRight ? bx : bx + width, by - 8);

    // Armored beveled track
    traceChamferRect(battleCtx, bx, by, width, height, 5);
    battleCtx.fillStyle = "#0b1628";
    battleCtx.fill();

    // Clipped HP Fill (directional symmetry: Player fills L->R, AI fills R->L)
    battleCtx.save();
    traceChamferRect(battleCtx, bx + 1, by + 1, width - 2, height - 2, 4);
    battleCtx.clip();

    // Fighting-game white/gold trailing damage ghost bar
    if (ghostRatio > ratio + 0.002) {
        const ghostW = (width - 2) * ghostRatio;
        const ghostX = alignRight ? bx + width - 1 - ghostW : bx + 1;
        const ghostGrad = battleCtx.createLinearGradient(0, by, 0, by + height);
        ghostGrad.addColorStop(0, "#ffffff");
        ghostGrad.addColorStop(1, "#f2cf66");
        battleCtx.fillStyle = ghostGrad;
        battleCtx.fillRect(ghostX, by + 1, ghostW, height - 2);
    }

    const fillW = (width - 2) * ratio;
    const fillX = alignRight ? bx + width - 1 - fillW : bx + 1;
    const barGrad = battleCtx.createLinearGradient(0, by, 0, by + height);
    if (alignRight) {
        barGrad.addColorStop(0, "#ff9957");
        barGrad.addColorStop(0.5, "#ea5826");
        barGrad.addColorStop(1, "#a63116");
    } else {
        barGrad.addColorStop(0, "#7cd2ff");
        barGrad.addColorStop(0.5, "#2a9df4");
        barGrad.addColorStop(1, "#145c9e");
    }
    battleCtx.fillStyle = barGrad;
    battleCtx.fillRect(fillX, by + 1, fillW, height - 2);

    // Brief white damage flash sweep inside HP bar
    if (flashActive) {
        battleCtx.fillStyle = `rgba(255, 255, 255, ${clamp(fb.hpBarFlash / 0.24, 0, 1) * 0.45})`;
        battleCtx.fillRect(fillX, by + 1, fillW, height - 2);
    }

    // Bastion Shield overlay bar
    if (shield > 0) {
        const shW = Math.min(width - 2, (width - 2) * shieldRatio);
        const shX = alignRight ? bx + 1 : bx + width - 1 - shW;
        battleCtx.fillStyle = "rgba(184, 224, 240, 0.85)";
        battleCtx.fillRect(shX, by + 1, shW, 4);
    }

    // Subtle 25% tactical ticks
    battleCtx.strokeStyle = "rgba(7, 14, 26, 0.42)";
    battleCtx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
        const tx = bx + (width / 4) * i;
        battleCtx.beginPath();
        battleCtx.moveTo(tx, by + 1);
        battleCtx.lineTo(tx, by + height - 1);
        battleCtx.stroke();
    }
    battleCtx.restore();

    // Outer steel bevel rim (flashes hot white/coral on hit)
    traceChamferRect(battleCtx, bx, by, width, height, 5);
    battleCtx.strokeStyle = flashActive ? (alignRight ? "#ffe49e" : "#ff9b8e") : "#7a9ec7";
    battleCtx.lineWidth = flashActive ? 2.1 : 1.5;
    battleCtx.stroke();
    battleCtx.restore();
}

function drawBallOwnerBadge(ball) {
    const isPlayer = ball === playerBall;
    const label = isPlayer ? "PLAYER" : (ball.isBoss ? "BOSS AI" : "AI");
    const accentColor = isPlayer ? "#6ccaff" : "#f79a3b";
    const bgColor = isPlayer ? "rgba(10, 31, 56, 0.92)" : "rgba(56, 20, 14, 0.92)";

    const placeAbove = ball.y + ball.radius + 26 > arena.bottom;
    const badgeW = label.length * 7.2 + 16;
    const badgeH = 16;
    const badgeCenterY = placeAbove ? ball.y - ball.radius - 19 : ball.y + ball.radius + 17;
    const x = clamp(ball.x - badgeW / 2, arena.left + 4, arena.right - badgeW - 4);
    const y = badgeCenterY - badgeH / 2;

    battleCtx.save();
    battleCtx.font = `700 9.5px ${FONT_DISPLAY}`;
    battleCtx.textAlign = "center";
    battleCtx.textBaseline = "middle";

    const tipY = placeAbove ? y + badgeH + 5 : y - 5;
    const baseY = placeAbove ? y + badgeH : y;
    const pointerX = clamp(ball.x, x + 6, x + badgeW - 6);
    battleCtx.fillStyle = accentColor;
    battleCtx.beginPath();
    battleCtx.moveTo(pointerX, tipY);
    battleCtx.lineTo(pointerX - 4, baseY);
    battleCtx.lineTo(pointerX + 4, baseY);
    battleCtx.closePath();
    battleCtx.fill();

    traceChamferRect(battleCtx, x, y, badgeW, badgeH, 4);
    battleCtx.fillStyle = bgColor;
    battleCtx.fill();
    battleCtx.strokeStyle = accentColor;
    battleCtx.lineWidth = 1.3;
    battleCtx.stroke();

    battleCtx.fillStyle = "#f2f7ff";
    battleCtx.fillText(label, x + badgeW / 2, y + badgeH / 2 + 0.5);
    battleCtx.restore();
}

function drawBall(ball) {
    battleCtx.save();
    battleCtx.globalAlpha = ball.effects.phase > 0 ? 0.36 : 1;

    const isPlayer = ball === playerBall;
    const teamColor = isPlayer ? "#6ccaff" : "#f79a3b";
    const skinSpec = BALL_SKIN_SPECS[ball.ballId];
    const skinImg = BALL_SKIN_IMAGES[ball.ballId];
    const fb = ball.hitFeedback;

    // Directional Squash-and-Stretch + Hit-Stop Micro Jitter on the orb body
    battleCtx.save();
    const jitter = (fb && fb.hitFlash > 0.08 && battle.vfx?.hitStop > 0) ? 2.2 : 0;
    const jx = jitter ? randomBetween(-jitter, jitter) : 0;
    const jy = jitter ? randomBetween(-jitter, jitter) : 0;
    battleCtx.translate(ball.x + jx, ball.y + jy);
    if (fb && fb.squash > 0.004) {
        const s = fb.squash;
        battleCtx.rotate(fb.squashAngle);
        battleCtx.scale(1 - s * 0.62, 1 + s * 0.56);
        battleCtx.rotate(-fb.squashAngle);
    }

    // Outer team marker ring so Player vs AI is always clear regardless of skin.
    battleCtx.save();
    battleCtx.strokeStyle = (fb && fb.hitFlash > 0.06) ? "#ffffff" : teamColor;
    battleCtx.lineWidth = (fb && fb.hitFlash > 0.06) ? 3.5 : 2.5;
    battleCtx.shadowColor = (fb && fb.hitFlash > 0.06) ? "#ffffff" : teamColor;
    battleCtx.shadowBlur = (fb && fb.hitFlash > 0.06) ? 18 : 12;
    battleCtx.globalAlpha *= 0.92;
    battleCtx.beginPath();
    battleCtx.arc(0, 0, ball.radius + 3, 0, Math.PI * 2);
    battleCtx.stroke();
    battleCtx.restore();

    if (skinSpec && isSpriteReady(skinImg)) {
        const drawSize = ball.radius * 2 * skinSpec.scale;
        battleCtx.save();
        battleCtx.shadowColor = ball.color;
        battleCtx.shadowBlur = 16;
        battleCtx.drawImage(skinImg, -drawSize / 2, -drawSize / 2, drawSize, drawSize);
        battleCtx.restore();
    } else {
        const g = battleCtx.createRadialGradient(-9, -10, 2, 0, 0, ball.radius);
        g.addColorStop(0, "#fff"); g.addColorStop(.3, ball.color); g.addColorStop(1, "#101c30");
        battleCtx.shadowColor = ball.color; battleCtx.shadowBlur = 22;
        battleCtx.beginPath(); battleCtx.arc(0, 0, ball.radius, 0, Math.PI * 2); battleCtx.fillStyle = g; battleCtx.fill();
        battleCtx.shadowBlur = 0; battleCtx.strokeStyle = teamColor; battleCtx.lineWidth = 2; battleCtx.stroke();
        battleCtx.beginPath(); battleCtx.arc(-8, -9, 6, 0, Math.PI * 2); battleCtx.fillStyle = "rgba(255,255,255,.75)"; battleCtx.fill();
    }

    // Crisp Circular Damage Flash Overlay (white-hot -> crimson/orange)
    if (fb && fb.hitFlash > 0) {
        const p = clamp(fb.hitFlash / 0.17, 0, 1);
        battleCtx.save();
        battleCtx.beginPath();
        battleCtx.arc(0, 0, ball.radius + 1, 0, Math.PI * 2);
        const flashGrad = battleCtx.createRadialGradient(0, 0, 2, 0, 0, ball.radius + 1);
        if (p > 0.55) {
            flashGrad.addColorStop(0, `rgba(255, 255, 255, ${p * 0.88})`);
            flashGrad.addColorStop(1, `rgba(255, 130, 90, ${p * 0.65})`);
        } else {
            flashGrad.addColorStop(0, `rgba(255, 210, 170, ${p * 0.65})`);
            flashGrad.addColorStop(1, `rgba(239, 68, 68, ${p * 0.72})`);
        }
        battleCtx.fillStyle = flashGrad;
        battleCtx.fill();
        battleCtx.restore();
    }

    // Hexagonal Ice-Cyan Ward Ripple when damage is blocked by Kebal / Bastion Shield
    if (fb && fb.shieldFlash > 0) {
        const p = clamp(fb.shieldFlash / 0.24, 0, 1);
        const hexR = ball.radius + 7 + (1 - p) * 14;
        battleCtx.save();
        battleCtx.globalAlpha = p * 0.9;
        battleCtx.strokeStyle = "#b8ecff";
        battleCtx.lineWidth = 2.6 * p + 0.8;
        battleCtx.beginPath();
        for (let i = 0; i < 6; i++) {
            const a = (Math.PI / 3) * i - Math.PI / 6;
            const px = Math.cos(a) * hexR;
            const py = Math.sin(a) * hexR;
            if (i === 0) battleCtx.moveTo(px, py);
            else battleCtx.lineTo(px, py);
        }
        battleCtx.closePath();
        battleCtx.stroke();
        battleCtx.restore();
    }
    battleCtx.restore();

    drawBallEffect(ball);
    battleCtx.restore();
    drawBallOwnerBadge(ball);
}

function drawBallEffect(ball) {
    const state = ball.skillState;
    const effectId = POWERUP_IDS.find(id => ball.effects[id] > 0);

    if (effectId) {
        const effect = POWERUPS[effectId];
        battleCtx.save(); battleCtx.beginPath(); battleCtx.arc(ball.x, ball.y, ball.radius + 8, 0, Math.PI * 2);
        battleCtx.strokeStyle = effect.color; battleCtx.lineWidth = 4; battleCtx.globalAlpha = .85;
        battleCtx.shadowColor = effect.color; battleCtx.shadowBlur = 18; battleCtx.stroke(); battleCtx.restore();
    }

    if (!state) return;

    // Bastion Iron Bulwark shield dome.
    if (state.skillShield > 0) {
        const bastionImg = SKILL_EFFECT_IMAGES.bastion;
        battleCtx.save();
        if (isSpriteReady(bastionImg)) {
            const shieldSize = (ball.radius + 8) * 2;
            battleCtx.shadowColor = "#60a5fa";
            battleCtx.shadowBlur = 16;
            battleCtx.drawImage(bastionImg, ball.x - shieldSize / 2, ball.y - shieldSize / 2, shieldSize, shieldSize);
        } else {
            battleCtx.strokeStyle = "#cbd5e1"; battleCtx.lineWidth = 3;
            battleCtx.shadowColor = "#93c5fd"; battleCtx.shadowBlur = 16;
            battleCtx.beginPath(); battleCtx.arc(ball.x, ball.y, ball.radius + 5, 0, Math.PI * 2); battleCtx.stroke();
        }
        battleCtx.shadowBlur = 0;
        battleCtx.fillStyle = "#e2e8f0"; battleCtx.font = `700 10px ${FONT_DISPLAY}`; battleCtx.textAlign = "center";
        battleCtx.fillText(`SHIELD ${Math.ceil(state.skillShield)}`, ball.x, ball.y - ball.radius - 12);
        battleCtx.restore();
    }

    // Blaze spiral aura.
    if (ball.ballId === "blaze" && state.blazeActive > 0) {
        const blazeImg = SKILL_EFFECT_IMAGES.blaze;
        battleCtx.save();
        if (isSpriteReady(blazeImg)) {
            const auraSize = (ball.radius + 19) * 2;
            battleCtx.translate(ball.x, ball.y);
            battleCtx.rotate(state.blazeActive * 3.2);
            battleCtx.globalAlpha *= 0.92;
            battleCtx.shadowColor = "#f97316";
            battleCtx.shadowBlur = 18;
            battleCtx.drawImage(blazeImg, -auraSize / 2, -auraSize / 2, auraSize, auraSize);
        } else {
            battleCtx.strokeStyle = "#fb923c"; battleCtx.lineWidth = 3;
            battleCtx.shadowColor = "#f97316"; battleCtx.shadowBlur = 18;
            battleCtx.beginPath(); battleCtx.arc(ball.x, ball.y, ball.radius + 13, state.blazeActive * 5, state.blazeActive * 5 + Math.PI * 1.65); battleCtx.stroke();
        }
        battleCtx.restore();
    }

    // GreatSword orbiting blade ring.
    if (ball.ballId === "greatsword") {
        const swordImg = SKILL_EFFECT_IMAGES.greatsword;
        if (isSpriteReady(swordImg)) {
            const ringSize = (ball.radius + 24) * 2;
            battleCtx.save();
            battleCtx.translate(ball.x, ball.y);
            battleCtx.rotate(state.greatswordAngle);
            battleCtx.shadowColor = "#fbbf24";
            battleCtx.shadowBlur = 12;
            battleCtx.drawImage(swordImg, -ringSize / 2, -ringSize / 2, ringSize, ringSize);
            battleCtx.restore();
        } else {
            const angle = state.greatswordAngle;
            const sx = ball.x + Math.cos(angle) * (ball.radius + 15);
            const sy = ball.y + Math.sin(angle) * (ball.radius + 15);
            battleCtx.save(); battleCtx.translate(sx, sy); battleCtx.rotate(angle + Math.PI / 4);
            battleCtx.shadowColor = "#e2e8f0"; battleCtx.shadowBlur = 12;
            battleCtx.fillStyle = "#f1f5f9"; battleCtx.strokeStyle = "#64748b"; battleCtx.lineWidth = 2;
            battleCtx.beginPath(); battleCtx.moveTo(0, -17); battleCtx.lineTo(7, 7); battleCtx.lineTo(0, 12); battleCtx.lineTo(-7, 7); battleCtx.closePath(); battleCtx.fill(); battleCtx.stroke();
            battleCtx.fillStyle = "#a16207"; battleCtx.fillRect(-3, 10, 6, 10); battleCtx.restore();
        }
    }

    // Burn status aura on target.
    if (state.status.burn > 0) {
        const blazeImg = SKILL_EFFECT_IMAGES.blaze;
        if (isSpriteReady(blazeImg)) {
            const burnSize = ball.radius * 2.45;
            battleCtx.save();
            battleCtx.translate(ball.x, ball.y);
            battleCtx.rotate(-battle.elapsed * 4.5);
            battleCtx.globalAlpha *= 0.72;
            battleCtx.shadowColor = "#f97316";
            battleCtx.shadowBlur = 12;
            battleCtx.drawImage(blazeImg, -burnSize / 2, -burnSize / 2, burnSize, burnSize);
            battleCtx.restore();
        }
    }

    // Frost freeze crystal overlay on target.
    if (state.status.freeze > 0) {
        const frostImg = SKILL_EFFECT_IMAGES.frost;
        if (isSpriteReady(frostImg)) {
            const frostSize = ball.radius * 2.35;
            battleCtx.save();
            battleCtx.globalAlpha *= 0.92;
            battleCtx.shadowColor = "#38bdf8";
            battleCtx.shadowBlur = 14;
            battleCtx.drawImage(frostImg, ball.x - frostSize / 2, ball.y - frostSize / 2, frostSize, frostSize);
            battleCtx.restore();
        }
    }

    // Volt electric stun / DoT overlay on target.
    if (state.status.stun > 0 || state.status.electric > 0) {
        const voltImg = SKILL_EFFECT_IMAGES.volt;
        if (isSpriteReady(voltImg)) {
            const voltW = ball.radius * 2.55;
            const voltH = ball.radius * 2.08;
            const jitterX = (Math.sin(battle.elapsed * 42) * 1.5);
            battleCtx.save();
            battleCtx.globalAlpha *= state.status.stun > 0 ? 0.98 : 0.78;
            battleCtx.shadowColor = "#facc15";
            battleCtx.shadowBlur = 14;
            battleCtx.drawImage(voltImg, ball.x - voltW / 2 + jitterX, ball.y - voltH / 2 - 5, voltW, voltH);
            battleCtx.restore();
        }
    }

    // Webbed trap overlay on target.
    if (state.status.webbed > 0) {
        const webImg = SKILL_EFFECT_IMAGES.web;
        if (isSpriteReady(webImg)) {
            const bandW = ball.radius * 2.3;
            for (const angle of [-0.32, 0.32]) {
                battleCtx.save();
                battleCtx.translate(ball.x, ball.y);
                battleCtx.rotate(angle);
                battleCtx.globalAlpha *= 0.9;
                battleCtx.drawImage(webImg, -bandW / 2, -5.5, bandW, 11);
                battleCtx.restore();
            }
        }
    }

    // Vampire crimson slash on bitten target & lifesteal pulse on Vampire ball.
    if (state.vampireHitEffect > 0) {
        const vampImg = SKILL_EFFECT_IMAGES.vampire;
        const progress = state.vampireHitEffect / 0.6;
        if (isSpriteReady(vampImg)) {
            const scale = 0.95 + (1 - progress) * 0.25;
            const vampW = ball.radius * 2.15 * scale;
            const vampH = ball.radius * 1.02 * scale;
            battleCtx.save();
            battleCtx.globalAlpha *= Math.min(1, progress * 1.3);
            battleCtx.shadowColor = "#dc2626";
            battleCtx.shadowBlur = 14;
            battleCtx.drawImage(vampImg, ball.x - vampW / 2, ball.y - vampH / 2, vampW, vampH);
            battleCtx.restore();
        }
    }
    if (state.vampireHealEffect > 0) {
        const progress = state.vampireHealEffect / 0.6;
        battleCtx.save();
        battleCtx.globalAlpha *= progress * 0.85;
        battleCtx.strokeStyle = "#ef4444";
        battleCtx.lineWidth = 3;
        battleCtx.shadowColor = "#dc2626";
        battleCtx.shadowBlur = 16;
        battleCtx.beginPath();
        battleCtx.arc(ball.x, ball.y, ball.radius + 4 + (1 - progress) * 10, 0, Math.PI * 2);
        battleCtx.stroke();
        battleCtx.restore();
    }

    // Fallback text/emoji markers only when corresponding skill sprite is not ready.
    const fallbackStatus =
        (state.status.freeze > 0 && !isSpriteReady(SKILL_EFFECT_IMAGES.frost)) ? "❄" :
        ((state.status.stun > 0 || state.status.electric > 0) && !isSpriteReady(SKILL_EFFECT_IMAGES.volt)) ? "⚡" :
        (state.status.webbed > 0 && !isSpriteReady(SKILL_EFFECT_IMAGES.web)) ? "🕸" :
        (state.status.burn > 0 && !isSpriteReady(SKILL_EFFECT_IMAGES.blaze)) ? "🔥" : "";
    if (fallbackStatus) {
        battleCtx.save(); battleCtx.font = "bold 17px Arial"; battleCtx.textAlign = "center";
        battleCtx.fillText(fallbackStatus, ball.x, ball.y - ball.radius - 9); battleCtx.restore();
    }
}

function drawAimArrow() {
    if (battle.phase !== "aim") return;
    const length = 165;
    const endX = playerBall.x + Math.cos(battle.aimAngle) * length;
    const endY = playerBall.y + Math.sin(battle.aimAngle) * length;

    battleCtx.save();
    // Aim reticle arc around player orb
    battleCtx.strokeStyle = "rgba(108, 202, 255, 0.55)";
    battleCtx.lineWidth = 2;
    battleCtx.beginPath();
    battleCtx.arc(playerBall.x, playerBall.y, playerBall.radius + 11, battle.aimAngle - 0.55, battle.aimAngle + 0.55);
    battleCtx.stroke();

    // Crisp segmented trajectory beam
    const grad = battleCtx.createLinearGradient(playerBall.x, playerBall.y, endX, endY);
    grad.addColorStop(0, "rgba(108, 202, 255, 0.95)");
    grad.addColorStop(1, "rgba(255, 255, 255, 0.95)");
    battleCtx.strokeStyle = grad;
    battleCtx.lineWidth = 2.5;
    battleCtx.setLineDash([9, 7]);
    battleCtx.beginPath();
    battleCtx.moveTo(playerBall.x + Math.cos(battle.aimAngle) * (playerBall.radius + 10), playerBall.y + Math.sin(battle.aimAngle) * (playerBall.radius + 10));
    battleCtx.lineTo(endX, endY);
    battleCtx.stroke();
    battleCtx.setLineDash([]);

    // Solid angular chevron arrowhead
    const a = Math.PI / 5.5;
    battleCtx.fillStyle = "#ffffff";
    battleCtx.beginPath();
    battleCtx.moveTo(endX + Math.cos(battle.aimAngle) * 5, endY + Math.sin(battle.aimAngle) * 5);
    battleCtx.lineTo(endX - 13 * Math.cos(battle.aimAngle - a), endY - 13 * Math.sin(battle.aimAngle - a));
    battleCtx.lineTo(endX - 8 * Math.cos(battle.aimAngle), endY - 8 * Math.sin(battle.aimAngle));
    battleCtx.lineTo(endX - 13 * Math.cos(battle.aimAngle + a), endY - 13 * Math.sin(battle.aimAngle + a));
    battleCtx.closePath();
    battleCtx.fill();
    battleCtx.restore();
}

function drawBattleHUD() {
    battleCtx.save();
    // Stage title header
    battleCtx.textAlign = "center";
    battleCtx.fillStyle = "#f2f7ff";
    battleCtx.font = `700 15px ${FONT_DISPLAY}`;
    battleCtx.fillText(STAGES[battle.stage].title, WIDTH / 2, 24);

    battleCtx.fillStyle = "#6ccaff";
    battleCtx.font = `700 10.5px ${FONT_DISPLAY}`;
    const stageSub = `STAGE ${String(battle.stage).padStart(2, "0")}${battle.stage === 5 ? ` · ROUND ${battle.round}/3 (${battle.playerRoundWins}-${battle.aiRoundWins})` : ""}`;
    battleCtx.fillText(stageSub, WIDTH / 2, 40);

    // Symmetrical Armored HP Bars
    drawHealthBar(65, 76, playerBall, false);
    drawHealthBar(631, 76, aiBall, true);

    // Center Chamfered Timer Plate
    const timerVal = battle.phase === "aim"
        ? Math.ceil(battle.aimTimer)
        : battle.phase === "battle"
            ? Math.max(0, Math.ceil(battle.maxTime - battle.elapsed))
            : "END";
    const timerW = 122;
    const timerH = 54;
    const timerX = WIDTH / 2 - timerW / 2;
    const timerY = 56;

    traceChamferRect(battleCtx, timerX, timerY, timerW, timerH, 10);
    const plateGrad = battleCtx.createLinearGradient(0, timerY, 0, timerY + timerH);
    plateGrad.addColorStop(0, battle.suddenDeath ? "#3b1716" : "#182d4a");
    plateGrad.addColorStop(1, battle.suddenDeath ? "#1f0c0d" : "#0c182c");
    battleCtx.fillStyle = plateGrad;
    battleCtx.fill();
    battleCtx.strokeStyle = battle.suddenDeath ? "#ef6654" : "#7ca2cc";
    battleCtx.lineWidth = 2;
    battleCtx.stroke();

    battleCtx.textAlign = "center";
    battleCtx.fillStyle = battle.suddenDeath ? "#ff8473" : "#ffffff";
    battleCtx.font = `700 24px ${FONT_DISPLAY}`;
    battleCtx.fillText(timerVal, WIDTH / 2, timerY + 30);

    battleCtx.fillStyle = battle.suddenDeath ? "#ffb5a8" : "#9db8d6";
    battleCtx.font = `700 9.5px ${FONT_DISPLAY}`;
    const timerLabel = battle.phase === "aim" ? "AIM TIMER" : battle.phase === "battle" ? (battle.suddenDeath ? "SUDDEN DEATH" : "BATTLE TIME") : "MATCH END";
    battleCtx.fillText(timerLabel, WIDTH / 2, timerY + 45);

    // Active Skill Readouts tucked cleanly beneath HP Bars
    const playerConfig = getBallConfig(playerBall.ballId);
    const aiConfig = getBallConfig(aiBall.ballId);
    battleCtx.textAlign = "left";
    battleCtx.font = `600 10.5px ${FONT_BODY}`;
    battleCtx.fillStyle = "#9bc8ee";
    battleCtx.fillText(`SKILL: ${playerConfig.skill}`, 65, 110);

    battleCtx.textAlign = "right";
    battleCtx.fillStyle = "#f2a993";
    battleCtx.fillText(`SKILL: ${aiConfig.skill}`, 895, 110);
    battleCtx.restore();
}

function drawPhaseInformation() {
    // Anchored in the bottom-right rail (x = 535..895, y = 492..536) so it NEVER collides with #powerupHud on the left.
    battleCtx.save();
    battleCtx.textAlign = "right";
    if (battle.phase === "aim") {
        battleCtx.fillStyle = "#6ccaff";
        battleCtx.font = `700 13px ${FONT_DISPLAY}`;
        battleCtx.fillText("BIDIK & LUNCURKAN ORB", arena.right, 511);
        battleCtx.fillStyle = "#aec6df";
        battleCtx.font = `500 10.5px ${FONT_BODY}`;
        battleCtx.fillText("Tahan mouse / sentuh untuk membidik, lepas untuk menembak", arena.right, 527);
    } else if (battle.phase === "battle") {
        battleCtx.fillStyle = battle.suddenDeath ? "#ff7b6b" : "#8ecaff";
        battleCtx.font = `700 12.5px ${FONT_DISPLAY}`;
        battleCtx.fillText(
            battle.suddenDeath ? "SUDDEN DEATH · KECEPATAN MENINGKAT!" : "PERTARUNGAN BERLANGSUNG",
            arena.right,
            516
        );
    }
    battleCtx.restore();
}

function drawBattleResult() {
    if (battle.phase !== "result") return;
    // Soft backdrop dim; crisp interactive Victory/Defeat card is rendered via #battleResultOverlay
    battleCtx.fillStyle = "rgba(4, 9, 18, 0.45)";
    battleCtx.fillRect(0, 0, WIDTH, HEIGHT);
}

function drawBattleVfx() {
    if (!battle.vfx) return;
    const vfx = battle.vfx;

    // 1. Logo-Inspired Starburst Impacts, Tangent Slash & Dual Shockwave Rings
    vfx.impacts.forEach(imp => {
        const t = 1 - clamp(imp.life / imp.maxLife, 0, 1); // 0 -> 1
        const easeOut = 1 - Math.pow(1 - t, 3);
        const fade = clamp(1 - t, 0, 1);

        battleCtx.save();
        battleCtx.translate(imp.x, imp.y);
        battleCtx.rotate(imp.angle);

        // Outer Expanding Shockwave Ring
        const ringR = 10 + imp.radius * easeOut;
        battleCtx.save();
        battleCtx.globalAlpha = fade * 0.78;
        battleCtx.strokeStyle = imp.accent;
        battleCtx.lineWidth = (1 - t) * (imp.heavy ? 4.5 : 3.2) + 0.8;
        battleCtx.beginPath();
        battleCtx.arc(0, 0, ringR, 0, Math.PI * 2);
        battleCtx.stroke();

        // Inner Echo Ring (cobalt vs orange split)
        if (t > 0.08) {
            const innerR = 6 + imp.radius * 0.68 * Math.pow(t, 0.72);
            battleCtx.globalAlpha = fade * 0.55;
            battleCtx.lineWidth = 1.8;
            battleCtx.strokeStyle = "#6ccaff";
            battleCtx.beginPath();
            battleCtx.arc(0, 0, innerR, Math.PI * 0.5, Math.PI * 1.5);
            battleCtx.stroke();
            battleCtx.strokeStyle = "#f79a3b";
            battleCtx.beginPath();
            battleCtx.arc(0, 0, innerR, -Math.PI * 0.5, Math.PI * 0.5);
            battleCtx.stroke();
        }
        battleCtx.restore();

        // Sharp Tangent Impact Slash Line
        if (t < 0.65) {
            const slashFade = 1 - t / 0.65;
            const slashLen = (32 + imp.radius * 0.75) * (0.55 + easeOut * 0.65);
            const slashW = Math.max(1.2, 5.5 * slashFade);
            battleCtx.save();
            battleCtx.globalAlpha = slashFade * 0.92;
            battleCtx.fillStyle = "#ffffff";
            battleCtx.beginPath();
            battleCtx.moveTo(0, -slashLen);
            battleCtx.lineTo(slashW, 0);
            battleCtx.lineTo(0, slashLen);
            battleCtx.lineTo(-slashW, 0);
            battleCtx.closePath();
            battleCtx.fill();
            battleCtx.restore();
        }

        // Jagged White-Hot / Cobalt / Flame Starburst (directly echoing orbclash-logo.webp)
        if (t < 0.55) {
            const starFade = 1 - t / 0.55;
            const s = imp.starScale * (0.65 + easeOut * 0.75);
            battleCtx.save();
            battleCtx.scale(s, s);
            battleCtx.globalAlpha = starFade;

            const drawHalfStar = (dir, fill) => {
                battleCtx.fillStyle = fill;
                battleCtx.beginPath();
                battleCtx.moveTo(0, -34);
                battleCtx.lineTo(dir * 7, -14);
                battleCtx.lineTo(dir * 22, -21);
                battleCtx.lineTo(dir * 12, -6);
                battleCtx.lineTo(dir * 26, 0);
                battleCtx.lineTo(dir * 12, 6);
                battleCtx.lineTo(dir * 21, 20);
                battleCtx.lineTo(dir * 7, 13);
                battleCtx.lineTo(0, 34);
                battleCtx.closePath();
                battleCtx.fill();
            };

            drawHalfStar(-1, "#6ccaff");
            drawHalfStar(1, "#f79a3b");

            // White-hot inner starburst core
            battleCtx.scale(0.58, 0.58);
            drawHalfStar(-1, "#ffffff");
            drawHalfStar(1, "#ffffff");
            battleCtx.restore();
        }

        battleCtx.restore();
    });

    // 2. Faceted Diamond Shards & Stretched Spark Needles
    vfx.particles.forEach(p => {
        const alpha = clamp(p.life / p.maxLife, 0, 1);
        battleCtx.save();
        battleCtx.translate(p.x, p.y);
        battleCtx.globalAlpha = alpha;
        battleCtx.fillStyle = p.color;

        if (p.type === "diamond") {
            battleCtx.rotate(p.angle);
            const sz = p.size * (0.45 + alpha * 0.65);
            battleCtx.beginPath();
            battleCtx.moveTo(0, -sz);
            battleCtx.lineTo(sz * 0.55, 0);
            battleCtx.lineTo(0, sz);
            battleCtx.lineTo(-sz * 0.55, 0);
            battleCtx.closePath();
            battleCtx.fill();
        } else {
            const velAngle = Math.atan2(p.vy, p.vx);
            battleCtx.rotate(velAngle);
            const len = p.size * (0.4 + alpha * 0.8);
            battleCtx.fillRect(-len * 0.5, -1.2, len, 2.4);
        }
        battleCtx.restore();
    });

    // 3. Crisp Floating Arcade Damage & Callout Numbers
    vfx.floatingTexts.forEach(ft => {
        const progress = 1 - clamp(ft.life / ft.maxLife, 0, 1);
        const alpha = progress < 0.72 ? 1 : clamp((1 - progress) / 0.28, 0, 1);
        const punchScale = progress < 0.16
            ? 1 + (ft.scalePop - 1) * (1 - progress / 0.16)
            : 1;

        battleCtx.save();
        battleCtx.translate(ft.x, ft.y);
        battleCtx.scale(punchScale, punchScale);
        battleCtx.globalAlpha = alpha;
        battleCtx.font = `700 ${ft.size}px ${FONT_DISPLAY}`;
        battleCtx.textAlign = "center";
        battleCtx.textBaseline = "middle";
        battleCtx.lineWidth = 4;
        battleCtx.lineJoin = "miter";
        battleCtx.strokeStyle = ft.stroke;
        battleCtx.strokeText(ft.text, 0, 0);
        battleCtx.fillStyle = ft.color;
        battleCtx.fillText(ft.text, 0, 0);
        battleCtx.restore();
    });
}

function drawBattle() {
    drawBattleBackground();

    // Apply directional camera shake strictly to the arena playfield & combat layer
    let shakeX = 0;
    let shakeY = 0;
    if (battle.vfx && battle.vfx.shakeTime > 0 && battle.vfx.shakeMag > 0.05) {
        const decay = battle.vfx.shakeTime / battle.vfx.shakeDuration;
        const mag = battle.vfx.shakeMag * decay * decay;
        const kick = Math.sin(decay * Math.PI * 5);
        shakeX = battle.vfx.shakeBiasX * mag * 0.55 * kick + randomBetween(-mag, mag) * 0.65;
        shakeY = battle.vfx.shakeBiasY * mag * 0.55 * kick + randomBetween(-mag, mag) * 0.65;
    }

    battleCtx.save();
    battleCtx.translate(shakeX, shakeY);
    drawArena();
    drawStageObstacles();
    drawPowerUpItems();
    drawSkillObjects();
    drawAimArrow();
    drawBall(playerBall);
    drawBall(aiBall);
    drawBattleVfx();
    battleCtx.restore();

    drawBattleHUD();
    drawPhaseInformation();
    drawBattleResult();
}

/* =========================================================
   14. PAUSE MENU, BATTLE BUTTONS, AND GAME LOOP
========================================================= */
function setPauseTab(tab) {
    const nextTab = tab === "settings" ? "settings" : "menu";
    battle.pauseTab = nextTab;
    const menuPanel = document.getElementById("pausePanelMenu");
    const settingsPanel = document.getElementById("pausePanelSettings");
    const tabMenuBtn = document.getElementById("pauseTabMenu");
    const tabSettingsBtn = document.getElementById("pauseTabSettings");

    if (menuPanel) menuPanel.classList.toggle("hidden", nextTab !== "menu");
    if (settingsPanel) settingsPanel.classList.toggle("hidden", nextTab !== "settings");
    if (tabMenuBtn) {
        tabMenuBtn.classList.toggle("active", nextTab === "menu");
        tabMenuBtn.setAttribute("aria-selected", String(nextTab === "menu"));
    }
    if (tabSettingsBtn) {
        tabSettingsBtn.classList.toggle("active", nextTab === "settings");
        tabSettingsBtn.setAttribute("aria-selected", String(nextTab === "settings"));
    }
}

function setBattlePaused(paused, tab = "menu", options = {}) {
    const shouldPause = !!paused && battle.active && (battle.phase === "aim" || battle.phase === "battle");
    const overlay = document.getElementById("pauseOverlay");
    const stagePill = document.getElementById("pauseStagePill");
    const wasPaused = battle.paused;

    battle.paused = shouldPause;
    if (shouldPause) {
        pointerIsDown = false;
        setPauseTab(tab);
        if (stagePill) {
            const stageData = STAGES[battle.stage];
            stagePill.textContent = `STAGE ${String(battle.stage).padStart(2, "0")} · ${stageData?.title || "ARENA"}`;
        }
        if (overlay) overlay.classList.remove("hidden");
        musicEngine.setDucked(true);
        if (!wasPaused && !options.silent) sfxEngine.play("pauseOpen");
    } else {
        if (overlay) overlay.classList.add("hidden");
        musicEngine.setDucked(false);
        if (wasPaused && !options.silent) sfxEngine.play("pauseClose");
    }
    updatePowerupHUD();
}

document.addEventListener("visibilitychange", () => {
    if (document.hidden && battle.active && !battle.paused && (battle.phase === "aim" || battle.phase === "battle")) {
        setBattlePaused(true, "menu", { silent: true });
    }
});

function leaveBattleTo(screenId) {
    sfxEngine.play("buttonClick");
    setBattlePaused(false, "menu", { silent: true });
    battle.active = false;
    battle.phase = "inactive";
    if (battle.transitionTimer) clearTimeout(battle.transitionTimer);
    pointerIsDown = false;
    hideBattleResultOverlay();
    updateStageCards();
    updateMainMenuShowcase();
    if (screenId === "shopMenu") {
        inspectedBallId = saveData.equipped;
        renderShop();
    }
    showScreen(screenId);
}

const pauseBattleBtn = document.getElementById("pauseBattleBtn");
const pauseTabMenu = document.getElementById("pauseTabMenu");
const pauseTabSettings = document.getElementById("pauseTabSettings");
const pauseResumeBtn = document.getElementById("pauseResumeBtn");
const pauseOpenSettingsBtn = document.getElementById("pauseOpenSettingsBtn");
const pauseRestartBtn = document.getElementById("pauseRestartBtn");
const pauseShopBtn = document.getElementById("pauseShopBtn");
const pauseStoryBtn = document.getElementById("pauseStoryBtn");
const pauseBackToMenuBtn = document.getElementById("pauseBackToMenuBtn");
const pauseSettingsResumeBtn = document.getElementById("pauseSettingsResumeBtn");

if (pauseBattleBtn) {
    pauseBattleBtn.addEventListener("click", () => {
        if (!battle.active || (battle.phase !== "aim" && battle.phase !== "battle")) return;
        setBattlePaused(!battle.paused, "menu");
    });
}
if (pauseTabMenu) {
    pauseTabMenu.addEventListener("click", () => { sfxEngine.play("buttonClick"); setPauseTab("menu"); });
}
if (pauseTabSettings) {
    pauseTabSettings.addEventListener("click", () => { sfxEngine.play("buttonClick"); setPauseTab("settings"); });
}
if (pauseResumeBtn) pauseResumeBtn.addEventListener("click", () => setBattlePaused(false));
if (pauseSettingsResumeBtn) pauseSettingsResumeBtn.addEventListener("click", () => setBattlePaused(false));
if (pauseOpenSettingsBtn) {
    pauseOpenSettingsBtn.addEventListener("click", () => { sfxEngine.play("buttonClick"); setPauseTab("settings"); });
}
if (pauseBackToMenuBtn) {
    pauseBackToMenuBtn.addEventListener("click", () => { sfxEngine.play("buttonClick"); setPauseTab("menu"); });
}
if (pauseRestartBtn) {
    pauseRestartBtn.addEventListener("click", () => { sfxEngine.play("buttonClick"); startStage(battle.stage); });
}
if (pauseShopBtn) pauseShopBtn.addEventListener("click", () => leaveBattleTo("shopMenu"));
if (pauseStoryBtn) pauseStoryBtn.addEventListener("click", () => leaveBattleTo("storyMenu"));

document.getElementById("restartBattleBtn").addEventListener("click", () => { sfxEngine.play("buttonClick"); startStage(battle.stage); });
document.getElementById("leaveBattleBtn").addEventListener("click", () => leaveBattleTo("storyMenu"));

const resultNextStageBtn = document.getElementById("resultNextStageBtn");
const resultRematchBtn = document.getElementById("resultRematchBtn");
const resultShopBtn = document.getElementById("resultShopBtn");
const resultStoryBtn = document.getElementById("resultStoryBtn");

if (resultNextStageBtn) {
    resultNextStageBtn.addEventListener("click", () => {
        sfxEngine.play("buttonConfirm");
        const nextStage = Math.min(5, battle.stage + 1);
        updateStageSelection(nextStage);
        startStage(nextStage);
    });
}
if (resultRematchBtn) {
    resultRematchBtn.addEventListener("click", () => {
        sfxEngine.play("buttonClick");
        startStage(battle.stage);
    });
}
if (resultShopBtn) {
    resultShopBtn.addEventListener("click", () => leaveBattleTo("shopMenu"));
}
if (resultStoryBtn) {
    resultStoryBtn.addEventListener("click", () => leaveBattleTo("storyMenu"));
}

let lastFrameTime = 0;
function gameLoop(timestamp) {
    const dt = lastFrameTime === 0 ? 0 : Math.min((timestamp - lastFrameTime) / 1000, .05);
    lastFrameTime = timestamp;
    if (battle.active) { updateBattle(dt); drawBattle(); }
    else { updateMenuAnimation(dt); drawMenuBackground(); }
    requestAnimationFrame(gameLoop);
}

/* =========================================================
   15. INITIALIZATION
========================================================= */
function initializeGame() {
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    [menuCanvas, battleCanvas].forEach(canvas => {
        canvas.width = WIDTH * pixelRatio;
        canvas.height = HEIGHT * pixelRatio;
        const context = canvas.getContext("2d");
        context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    });
    updateStageCards();
    updateStageSelection(1);
    updateStoryLoadoutChip();
    updateMainMenuShowcase();
    renderShop();
    updateGoldDisplays();
    updatePowerupHUD();
    requestAnimationFrame(gameLoop);
}
initializeGame();
