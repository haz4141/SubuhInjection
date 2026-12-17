// SubuhInjection - Extreme Wake-Up System
// Developed by HazTech Digital 2026

class SubuhInjection {
    constructor() {
        this.alarmTime = { hours: 5, minutes: 0 }; // Default 5:00 AM
        this.alarmActive = false;
        this.alarmPhase = 0; // 0 = inactive, 1 = first alarm, 2 = second alarm (with challenge)
        this.alarmSound = document.getElementById('alarmSound');
        this.attempts = 0;

        // Pool of loud alarm sounds — random each trigger so it never gets boring
        this.alarmSounds = [
            'heavyalarm.mp3',
            'alarm2.mp3',
            'alarm3.mp3'
        ];
        this.currentSoundIndex = -1; // tracks which sound is playing
        this.soundBlobs = {};        // sounds downloaded in advance, so ringing needs no internet

        this.nextAlarmAt = null;     // timestamp of the next ring (phase 1, or phase 2 after a snooze)
        this.snoozed = false;        // true while waiting for phase 2
        this.ringing = false;        // true from trigger until the user stops it
        this.quietSrc = null;        // near-silent loop played while armed
        this.lastPosition = 0;       // playback position at the last watchdog check
        this.lastProgressAt = 0;     // last time the sound was seen actually moving
        this.lastSwitchAt = 0;
        this.audioContext = null;
        this.siren = null;           // backup siren, used if the sound files fail
        this.wakeLock = null;

        this.num1 = 0;
        this.num2 = 0;
        this.correctAnswer = 0;

        this.initializeElements();
        this.loadSavedTime();
        this.attachEventListeners();
        this.startClock();
        this.checkAlarm();
        this.updateAlarmTimeDisplay();
    }

    initializeElements() {
        // Main Interface
        this.mainInterface = document.getElementById('mainInterface');
        this.alarmInterface = document.getElementById('alarmInterface');
        this.challengeInterface = document.getElementById('challengeInterface');

        // Buttons
        this.activateBtn = document.getElementById('activateBtn');
        this.stopBtn = document.getElementById('stopBtn');
        this.submitBtn = document.getElementById('submitBtn');
        this.setTimeBtn = document.getElementById('setTimeBtn');

        // Time inputs
        this.hoursInput = document.getElementById('hoursInput');
        this.minutesInput = document.getElementById('minutesInput');

        // Display elements
        this.alarmTimeDisplay = document.getElementById('alarmTime');
        this.currentTimeDisplay = document.getElementById('currentTime');
        this.statusDot = document.getElementById('statusDot');
        this.statusText = document.getElementById('statusText');
        this.phaseIndicator = document.getElementById('phaseIndicator');
        this.alarmMessage = document.getElementById('alarmMessage');
        this.answerInput = document.getElementById('answerInput');
        this.errorMessage = document.getElementById('errorMessage');
        this.attemptCount = document.getElementById('attemptCount');
        this.questionDisplay = document.getElementById('questionDisplay');
    }

    attachEventListeners() {
        this.activateBtn.addEventListener('click', () => this.activateAlarm());
        this.stopBtn.addEventListener('click', () => this.handleStopButton());
        this.submitBtn.addEventListener('click', () => this.checkAnswer());
        this.setTimeBtn.addEventListener('click', () => this.setAlarmTime());

        // Allow Enter key to submit answer
        this.answerInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') {
                this.checkAnswer();
            }
        });

        // Apply the time once the user finishes typing (not on every key, which
        // would fight with the typing). Works even if SET is never clicked.
        [this.hoursInput, this.minutesInput].forEach(input => {
            input.addEventListener('focus', () => input.select());
            input.addEventListener('change', () => this.applyTimeInputs());
        });

        // Anything that pauses the sound without the user stopping the alarm
        // (headset unplugged, phone call, media key) gets overridden.
        this.alarmSound.addEventListener('pause', () => this.keepPlaying());
        this.alarmSound.addEventListener('error', () => {
            if (this.ringing) this.startSiren();
        });
        ['click', 'keydown', 'touchend'].forEach(type =>
            document.addEventListener(type, () => this.keepPlaying()));
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) {
                this.keepPlaying();
                this.requestWakeLock();
            }
        });

        if ('mediaSession' in navigator) {
            ['play', 'pause', 'stop'].forEach(action => {
                try {
                    navigator.mediaSession.setActionHandler(action, () => this.keepPlaying());
                } catch (e) { /* action not supported */ }
            });
        }

        // Closing or refreshing the page kills the alarm, so ask first
        window.addEventListener('beforeunload', (e) => {
            if (this.alarmActive) {
                e.preventDefault();
                e.returnValue = '';
            }
        });
    }

    loadSavedTime() {
        try {
            const saved = JSON.parse(localStorage.getItem('alarmTime'));
            if (saved && Number.isInteger(saved.hours) && saved.hours >= 0 && saved.hours <= 23 &&
                Number.isInteger(saved.minutes) && saved.minutes >= 0 && saved.minutes <= 59) {
                this.alarmTime = { hours: saved.hours, minutes: saved.minutes };
            }
        } catch (e) { /* nothing usable saved, keep the default */ }
        this.showTimeInInputs();
    }

    showTimeInInputs() {
        this.hoursInput.value = this.padZero(this.alarmTime.hours);
        this.minutesInput.value = this.padZero(this.alarmTime.minutes);
    }

    // Reads the boxes, saves the time and moves the alarm if it is armed.
    // An empty box keeps its previous value.
    applyTimeInputs() {
        const read = (input, max, previous) => {
            const value = parseInt(input.value, 10);
            return isNaN(value) ? previous : Math.min(Math.max(value, 0), max);
        };
        this.alarmTime = {
            hours: read(this.hoursInput, 23, this.alarmTime.hours),
            minutes: read(this.minutesInput, 59, this.alarmTime.minutes)
        };
        this.showTimeInInputs();
        this.updateAlarmTimeDisplay();
        try {
            localStorage.setItem('alarmTime', JSON.stringify(this.alarmTime));
        } catch (e) { /* storage blocked, time still applies to this visit */ }

        if (this.alarmActive && !this.ringing && !this.snoozed) {
            this.nextAlarmAt = this.getNextAlarmTime();
        }
    }

    setAlarmTime() {
        this.applyTimeInputs();
        const { hours, minutes } = this.alarmTime;
        const timeString = this.formatTime(hours, minutes);
        if (this.ringing || this.snoozed) {
            this.showNotification(`⚠️ Current alarm still running. ${timeString} applies to the next activation.`);
            return;
        }
        this.showNotification(`⏰ Alarm time set to ${timeString}`);
    }

    updateAlarmTimeDisplay() {
        const timeString = this.formatTime(this.alarmTime.hours, this.alarmTime.minutes);
        this.alarmTimeDisplay.textContent = timeString;
    }

    formatTime(hours, minutes) {
        const period = hours >= 12 ? 'PM' : 'AM';
        const displayHours = hours === 0 ? 12 : (hours > 12 ? hours - 12 : hours);
        const displayMinutes = minutes.toString().padStart(2, '0');
        return `${displayHours}:${displayMinutes} ${period}`;
    }


    startClock() {
        this.updateClock();
        setInterval(() => this.updateClock(), 1000);
    }

    updateClock() {
        const now = new Date();
        const hours = now.getHours();
        const minutes = now.getMinutes();
        const seconds = now.getSeconds();

        const formattedTime = `${this.padZero(hours)}:${this.padZero(minutes)}:${this.padZero(seconds)}`;
        this.currentTimeDisplay.textContent = formattedTime;
    }

    padZero(num) {
        return num.toString().padStart(2, '0');
    }

    // Next time the clock hits the alarm time (today or tomorrow)
    getNextAlarmTime() {
        const next = new Date();
        next.setHours(this.alarmTime.hours, this.alarmTime.minutes, 0, 0);
        if (next.getTime() <= Date.now()) {
            next.setDate(next.getDate() + 1);
        }
        return next.getTime();
    }

    checkAlarm() {
        setInterval(() => {
            if (!this.alarmActive) return;

            // ">=" and not an exact second: browsers delay timers in background
            // tabs, so a late check must still ring.
            if (!this.ringing && this.nextAlarmAt !== null && Date.now() >= this.nextAlarmAt) {
                this.triggerAlarm(this.snoozed ? 2 : 1);
            }

            this.keepPlaying();
            if (this.ringing) this.checkSoundProgress();
        }, 1000);
    }

    activateAlarm() {
        this.applyTimeInputs();
        if (this.alarmActive) return; // already armed, don't disturb a pending snooze

        this.alarmActive = true;
        this.nextAlarmAt = this.getNextAlarmTime();
        this.prepareAudio();
        this.requestWakeLock();
        this.statusDot.classList.add('active');
        this.statusText.textContent = 'ARMED';
        this.activateBtn.textContent = '🔥 ALARM ARMED';
        this.activateBtn.style.background = 'linear-gradient(135deg, #00ff00, #00cc00)';
        this.activateBtn.style.boxShadow = '0 8px 32px rgba(0, 255, 0, 0.4)';

        // Show notification with actual alarm time
        const timeString = this.formatTime(this.alarmTime.hours, this.alarmTime.minutes);
        this.showNotification(`⏰ Alarm activated! Set for ${timeString}`);

        // For testing purposes, you can trigger the alarm immediately
        // Uncomment the line below to test:
        // setTimeout(() => this.triggerAlarm(1), 2000);
    }

    triggerAlarm(phase) {
        this.alarmPhase = phase;
        this.nextAlarmAt = null;
        this.snoozed = false;

        if (phase === 1) {
            // First alarm - can be snoozed
            this.showAlarmInterface();
            this.playAlarm();
            this.phaseIndicator.textContent = 'PHASE 1';
            this.alarmMessage.textContent = 'First alarm! Tap to snooze for 1 minute.';
        } else if (phase === 2) {
            // Second alarm - requires math challenge
            this.showChallengeInterface();
            this.playAlarm();
            this.attempts = 0;
            this.attemptCount.textContent = this.attempts;
            this.answerInput.value = '';
            this.errorMessage.textContent = '';
            this.generateRandomQuestion();
        }
    }

    handleStopButton() {
        if (this.alarmPhase === 1) {
            // First alarm - snooze for 1 minute
            this.stopAlarm();
            this.alarmPhase = 0;
            this.showMainInterface();
            this.showNotification('Snoozed for 1 minute...');

            // Second alarm after 1 minute
            this.snoozed = true;
            this.nextAlarmAt = Date.now() + 60000;
        }
    }

    generateRandomQuestion() {
        // Generate two random 3-digit numbers (100-999) for addition
        this.num1 = Math.floor(Math.random() * 900) + 100;
        this.num2 = Math.floor(Math.random() * 900) + 100;
        this.correctAnswer = this.num1 + this.num2;

        // Update the question display
        if (this.questionDisplay) {
            this.questionDisplay.textContent = `${this.num1} + ${this.num2} = ?`;
        }
    }

    checkAnswer() {
        const userAnswer = parseInt(this.answerInput.value);
        this.attempts++;
        this.attemptCount.textContent = this.attempts;

        if (userAnswer === this.correctAnswer) {
            // Correct answer!
            this.alarmActive = false;
            this.stopAlarm();
            this.releaseWakeLock();
            this.alarmPhase = 0;
            this.showMainInterface();
            this.resetAlarmButton();
            this.showNotification('✅ Correct! Alarm disabled. Good morning!');
            this.errorMessage.textContent = '';
        } else {
            // Wrong answer
            this.errorMessage.textContent = `❌ Wrong! Try again. (Attempt ${this.attempts})`;
            this.answerInput.value = '';
            this.answerInput.focus();

            // Shake effect
            this.challengeInterface.style.animation = 'none';
            setTimeout(() => {
                this.challengeInterface.style.animation = 'fadeIn 0.5s ease';
            }, 10);
        }
    }

    // Runs on the ACTIVATE click, while the browser allows us to start audio
    prepareAudio() {
        // A near-silent loop keeps the tab awake overnight and keeps the audio
        // element unlocked, so the alarm is not blocked as autoplay later.
        if (!this.quietSrc) this.quietSrc = this.createQuietLoop();
        this.alarmSound.src = this.quietSrc;
        this.keepPlaying();

        try {
            const AudioContextClass = window.AudioContext || window.webkitAudioContext;
            if (!this.audioContext) this.audioContext = new AudioContextClass();
            this.audioContext.resume().catch(() => {});
        } catch (e) {
            console.error('Backup siren unavailable:', e);
        }

        // Not possible when opened as a local file, where it isn't needed either
        if (location.protocol.startsWith('http')) {
            this.alarmSounds.forEach(name => {
                if (this.soundBlobs[name]) return;
                fetch(name)
                    .then(response => {
                        if (!response.ok) throw new Error(`HTTP ${response.status}`);
                        return response.blob();
                    })
                    .then(blob => { this.soundBlobs[name] = URL.createObjectURL(blob); })
                    .catch(e => console.error('Could not preload', name, e));
            });
        }
    }

    // 10 seconds of a 30 Hz tone at about -60 dB, as a WAV file
    createQuietLoop() {
        const rate = 8000;
        const samples = rate * 10;
        const view = new DataView(new ArrayBuffer(44 + samples * 2));
        const text = (offset, value) => {
            for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
        };
        text(0, 'RIFF');
        view.setUint32(4, 36 + samples * 2, true);
        text(8, 'WAVEfmt ');
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true);
        view.setUint16(22, 1, true);
        view.setUint32(24, rate, true);
        view.setUint32(28, rate * 2, true);
        view.setUint16(32, 2, true);
        view.setUint16(34, 16, true);
        text(36, 'data');
        view.setUint32(40, samples * 2, true);
        for (let i = 0; i < samples; i++) {
            view.setInt16(44 + i * 2, Math.round(33 * Math.sin(2 * Math.PI * 30 * i / rate)), true);
        }
        return URL.createObjectURL(new Blob([view.buffer], { type: 'audio/wav' }));
    }

    playAlarm() {
        this.ringing = true;
        this.lastProgressAt = Date.now();
        this.playRandomSound();
    }

    playRandomSound() {
        // Pick a random alarm sound — different every time!
        let newIndex;
        do {
            newIndex = Math.floor(Math.random() * this.alarmSounds.length);
        } while (newIndex === this.currentSoundIndex && this.alarmSounds.length > 1);
        this.currentSoundIndex = newIndex;

        const chosenSound = this.alarmSounds[this.currentSoundIndex];
        this.alarmSound.src = this.soundBlobs[chosenSound] || chosenSound;
        this.lastPosition = 0;
        this.lastSwitchAt = Date.now();
        this.keepPlaying();
    }

    // Safe to call any time: while armed, makes sure the sound is playing
    keepPlaying() {
        if (!this.alarmActive) return;

        this.alarmSound.loop = true;
        this.alarmSound.muted = false;
        this.alarmSound.volume = 1;
        if (this.alarmSound.paused) {
            this.alarmSound.play().catch(error => {
                if (error.name !== 'AbortError') console.error('Error playing sound, will retry:', error);
            });
        }
        if (this.audioContext && this.audioContext.state !== 'running') {
            this.audioContext.resume().catch(() => {});
        }
    }

    // "Playing" isn't proof of sound, so check that the position really moves
    checkSoundProgress() {
        const now = Date.now();
        const position = this.alarmSound.currentTime;

        if (position !== this.lastPosition && !this.alarmSound.paused) {
            this.lastPosition = position;
            this.lastProgressAt = now;
            this.stopSiren();
            return;
        }
        if (now - this.lastProgressAt >= 3000) {
            this.startSiren();
            // Give each file time to load before trying another one
            if (now - this.lastSwitchAt >= 8000) this.playRandomSound();
        }
    }

    startSiren() {
        if (this.siren || !this.audioContext) return;

        const ctx = this.audioContext;
        const tone = ctx.createOscillator();
        const sweep = ctx.createOscillator();
        const sweepDepth = ctx.createGain();
        const volume = ctx.createGain();
        tone.type = 'square';
        tone.frequency.value = 900;
        sweep.frequency.value = 2;
        sweepDepth.gain.value = 400;
        volume.gain.value = 0.5;
        sweep.connect(sweepDepth).connect(tone.frequency);
        tone.connect(volume).connect(ctx.destination);
        tone.start();
        sweep.start();
        this.siren = { tone, sweep, volume };
    }

    stopSiren() {
        if (!this.siren) return;
        this.siren.tone.stop();
        this.siren.sweep.stop();
        this.siren.volume.disconnect();
        this.siren = null;
    }

    // Only called when the user stops the alarm
    stopAlarm() {
        this.ringing = false;
        this.stopSiren();
        if (this.alarmActive) {
            // Snoozed: go back to the near-silent loop until phase 2
            this.alarmSound.src = this.quietSrc;
            this.keepPlaying();
        } else {
            this.alarmSound.pause();
        }
    }

    // Keeps the screen on while armed, where the browser supports it
    async requestWakeLock() {
        if (!this.alarmActive || !('wakeLock' in navigator)) return;
        if (this.wakeLock && !this.wakeLock.released) return;
        try {
            const lock = await navigator.wakeLock.request('screen');
            if (this.alarmActive) {
                this.wakeLock = lock;
            } else {
                lock.release();
            }
        } catch (e) {
            console.error('Could not keep the screen on:', e);
        }
    }

    releaseWakeLock() {
        if (this.wakeLock) this.wakeLock.release().catch(() => {});
        this.wakeLock = null;
    }

    showMainInterface() {
        this.mainInterface.classList.add('active');
        this.alarmInterface.classList.remove('active');
        this.challengeInterface.classList.remove('active');
    }

    showAlarmInterface() {
        this.mainInterface.classList.remove('active');
        this.alarmInterface.classList.add('active');
        this.challengeInterface.classList.remove('active');
    }

    showChallengeInterface() {
        this.mainInterface.classList.remove('active');
        this.alarmInterface.classList.remove('active');
        this.challengeInterface.classList.add('active');

        // Focus on input after a short delay
        setTimeout(() => {
            this.answerInput.focus();
        }, 500);
    }

    resetAlarmButton() {
        this.statusDot.classList.remove('active');
        this.statusText.textContent = 'STANDBY';
        this.activateBtn.innerHTML = '<span class="btn-icon">🔥</span>ACTIVATE ALARM';
        this.activateBtn.style.background = 'linear-gradient(135deg, var(--neon-red), var(--neon-orange))';
        this.activateBtn.style.boxShadow = '0 8px 32px rgba(255, 0, 51, 0.4), 0 0 20px var(--neon-red)';
    }

    showNotification(message) {
        // Create notification element
        const notification = document.createElement('div');
        notification.style.cssText = `
            position: fixed;
            top: 20px;
            right: 20px;
            background: rgba(0, 0, 0, 0.9);
            color: white;
            padding: 20px 30px;
            border-radius: 10px;
            border: 2px solid var(--neon-orange);
            box-shadow: 0 8px 32px rgba(255, 102, 0, 0.6);
            font-family: 'Rajdhani', sans-serif;
            font-size: 16px;
            font-weight: 700;
            z-index: 1000;
            animation: slideIn 0.5s ease;
        `;
        notification.textContent = message;
        document.body.appendChild(notification);

        // Remove after 3 seconds
        setTimeout(() => {
            notification.style.animation = 'slideOut 0.5s ease';
            setTimeout(() => {
                document.body.removeChild(notification);
            }, 500);
        }, 3000);
    }
}

// Add notification animations to CSS dynamically
const style = document.createElement('style');
style.textContent = `
    @keyframes slideIn {
        from {
            transform: translateX(400px);
            opacity: 0;
        }
        to {
            transform: translateX(0);
            opacity: 1;
        }
    }
    
    @keyframes slideOut {
        from {
            transform: translateX(0);
            opacity: 1;
        }
        to {
            transform: translateX(400px);
            opacity: 0;
        }
    }
`;
document.head.appendChild(style);

// Initialize the application when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
    new SubuhInjection();
});
