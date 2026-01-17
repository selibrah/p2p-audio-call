// ============================================================
// P2P Audio Call Client
// WebRTC with network resilience (ICE restart, adaptive bitrate)
// ============================================================

// Configuration
// Auto-detect: use WSS in production, WS locally
const isLocal = window.location.protocol === 'file:' || window.location.hostname === 'localhost';
const SIGNALING_URL = isLocal
    ? 'ws://localhost:3001'
    : 'wss://YOUR_RENDER_URL.onrender.com';  // ← Replace with your Render URL after deploy
const RTC_CONFIG = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
    ],
    iceCandidatePoolSize: 10,
};

const AUDIO_CONSTRAINTS = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    sampleRate: 48000,
    channelCount: 1,
};

// State
let socket = null;
let peerConnection = null;
let localStream = null;
let isInitiator = false;
let currentRoomId = null;
let reconnectAttempts = 0;
let statsInterval = null;
let audioContext = null;

// DOM Elements
const roomIdInput = document.getElementById('roomId');
const joinBtn = document.getElementById('joinBtn');
const leaveBtn = document.getElementById('leaveBtn');
const connectionStatus = document.getElementById('connectionStatus');
const callStatus = document.getElementById('callStatus');
const networkStatus = document.getElementById('networkStatus');
const remoteAudio = document.getElementById('remoteAudio');
const localVisualizer = document.getElementById('localVisualizer');
const remoteVisualizer = document.getElementById('remoteVisualizer');

// ============================================================
// UI Helpers
// ============================================================

function updateConnectionStatus(status, className) {
    connectionStatus.textContent = status;
    connectionStatus.className = `status ${className}`;
}

function updateCallStatus(status) {
    callStatus.textContent = status;
}

function updateNetworkStatus(status) {
    networkStatus.textContent = status;
}

function setButtonState(joined) {
    joinBtn.disabled = joined;
    leaveBtn.disabled = !joined;
    roomIdInput.disabled = joined;
}

// ============================================================
// Audio Visualization
// ============================================================

function createAudioVisualizer(stream, canvas) {
    if (!audioContext) {
        audioContext = new (window.AudioContext || window.webkitAudioContext)();
    }

    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 256;

    const source = audioContext.createMediaStreamSource(stream);
    source.connect(analyser);

    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);
    const ctx = canvas.getContext('2d');

    function draw() {
        requestAnimationFrame(draw);

        analyser.getByteFrequencyData(dataArray);

        ctx.fillStyle = 'rgba(0, 0, 0, 0.3)';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const barWidth = (canvas.width / bufferLength) * 2.5;
        let x = 0;

        for (let i = 0; i < bufferLength; i++) {
            const barHeight = (dataArray[i] / 255) * canvas.height;

            // Gradient from purple to cyan
            const gradient = ctx.createLinearGradient(0, canvas.height, 0, 0);
            gradient.addColorStop(0, '#7c3aed');
            gradient.addColorStop(1, '#06b6d4');
            ctx.fillStyle = gradient;

            ctx.fillRect(x, canvas.height - barHeight, barWidth, barHeight);
            x += barWidth + 1;
        }
    }

    draw();
    return { analyser, source };
}

// ============================================================
// WebSocket Signaling
// ============================================================

function connectSignaling() {
    return new Promise((resolve, reject) => {
        socket = new WebSocket(SIGNALING_URL);

        socket.onopen = () => {
            console.log('📡 Signaling connected');
            updateConnectionStatus('Connected to server', 'connected');
            reconnectAttempts = 0;
            resolve();
        };

        socket.onclose = () => {
            console.log('📡 Signaling disconnected');
            updateConnectionStatus('Disconnected', 'disconnected');

            // Auto-reconnect if we were in a room
            if (currentRoomId && reconnectAttempts < 5) {
                const delay = Math.min(1000 * Math.pow(2, reconnectAttempts), 30000);
                reconnectAttempts++;
                console.log(`Reconnecting in ${delay}ms (attempt ${reconnectAttempts})`);
                setTimeout(() => {
                    connectSignaling().then(() => {
                        sendMessage({ type: 'join', roomId: currentRoomId });
                    });
                }, delay);
            }
        };

        socket.onerror = (error) => {
            console.error('📡 Signaling error:', error);
            reject(error);
        };

        socket.onmessage = (event) => {
            handleSignalingMessage(JSON.parse(event.data));
        };
    });
}

function sendMessage(message) {
    if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(message));
        console.log('📤 Sent:', message.type);
    }
}

async function handleSignalingMessage(message) {
    console.log('📥 Received:', message.type);

    switch (message.type) {
        case 'joined':
            isInitiator = message.isInitiator;
            updateCallStatus(isInitiator ? 'Waiting for peer...' : 'Peer found, connecting...');

            if (!isInitiator) {
                // If not initiator, wait for offer
            }
            break;

        case 'peer-joined':
            updateCallStatus('Peer joined, creating offer...');
            // Create and send offer
            await createOffer();
            break;

        case 'peer-left':
            updateCallStatus('Peer disconnected');
            closePeerConnection();
            break;

        case 'offer':
            await handleOffer(message.sdp);
            break;

        case 'answer':
            await handleAnswer(message.sdp);
            break;

        case 'ice-candidate':
            await handleIceCandidate(message.candidate);
            break;

        case 'error':
            console.error('Server error:', message.message);
            updateCallStatus(`Error: ${message.message}`);
            break;
    }
}

// ============================================================
// WebRTC Peer Connection
// ============================================================

async function createPeerConnection() {
    peerConnection = new RTCPeerConnection(RTC_CONFIG);

    // Add local audio tracks
    if (localStream) {
        localStream.getTracks().forEach(track => {
            peerConnection.addTrack(track, localStream);
        });
    }

    // Handle incoming tracks
    peerConnection.ontrack = (event) => {
        console.log('🔊 Remote track received');
        remoteAudio.srcObject = event.streams[0];
        createAudioVisualizer(event.streams[0], remoteVisualizer);
        updateCallStatus('Connected - Audio active');
    };

    // Handle ICE candidates
    peerConnection.onicecandidate = (event) => {
        if (event.candidate) {
            sendMessage({
                type: 'ice-candidate',
                candidate: event.candidate.toJSON(),
            });
        }
    };

    // Monitor connection state
    peerConnection.onconnectionstatechange = () => {
        const state = peerConnection.connectionState;
        console.log('🔗 Connection state:', state);

        switch (state) {
            case 'connecting':
                updateCallStatus('Connecting...');
                break;
            case 'connected':
                updateCallStatus('Connected - Audio active');
                startStatsMonitoring();
                break;
            case 'disconnected':
                updateCallStatus('Connection interrupted');
                updateNetworkStatus('Reconnecting...');
                // Attempt ICE restart
                attemptIceRestart();
                break;
            case 'failed':
                updateCallStatus('Connection failed');
                updateNetworkStatus('Failed');
                attemptIceRestart();
                break;
            case 'closed':
                updateCallStatus('Call ended');
                stopStatsMonitoring();
                break;
        }
    };

    // Monitor ICE connection state
    peerConnection.oniceconnectionstatechange = () => {
        console.log('🧊 ICE state:', peerConnection.iceConnectionState);
    };

    return peerConnection;
}

async function createOffer() {
    if (!peerConnection) {
        await createPeerConnection();
    }

    try {
        const offer = await peerConnection.createOffer({
            offerToReceiveAudio: true,
            offerToReceiveVideo: false,
        });

        await peerConnection.setLocalDescription(offer);

        sendMessage({
            type: 'offer',
            sdp: peerConnection.localDescription,
        });
    } catch (error) {
        console.error('Error creating offer:', error);
    }
}

async function handleOffer(sdp) {
    if (!peerConnection) {
        await createPeerConnection();
    }

    try {
        await peerConnection.setRemoteDescription(new RTCSessionDescription(sdp));

        const answer = await peerConnection.createAnswer();
        await peerConnection.setLocalDescription(answer);

        sendMessage({
            type: 'answer',
            sdp: peerConnection.localDescription,
        });
    } catch (error) {
        console.error('Error handling offer:', error);
    }
}

async function handleAnswer(sdp) {
    try {
        await peerConnection.setRemoteDescription(new RTCSessionDescription(sdp));
    } catch (error) {
        console.error('Error handling answer:', error);
    }
}

async function handleIceCandidate(candidate) {
    try {
        if (peerConnection && candidate) {
            await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
        }
    } catch (error) {
        console.error('Error adding ICE candidate:', error);
    }
}

function closePeerConnection() {
    if (peerConnection) {
        peerConnection.close();
        peerConnection = null;
    }
    remoteAudio.srcObject = null;
    stopStatsMonitoring();
}

// ============================================================
// Network Resilience
// ============================================================

async function attemptIceRestart() {
    if (!peerConnection || !isInitiator) return;

    console.log('🔄 Attempting ICE restart...');
    updateNetworkStatus('ICE restart...');

    try {
        peerConnection.restartIce();

        const offer = await peerConnection.createOffer({ iceRestart: true });
        await peerConnection.setLocalDescription(offer);

        sendMessage({
            type: 'offer',
            sdp: peerConnection.localDescription,
        });
    } catch (error) {
        console.error('ICE restart failed:', error);
    }
}

function startStatsMonitoring() {
    stopStatsMonitoring();

    statsInterval = setInterval(async () => {
        if (!peerConnection) return;

        try {
            const stats = await peerConnection.getStats();
            let packetsLost = 0;
            let packetsSent = 0;
            let roundTripTime = 0;
            let jitter = 0;

            stats.forEach(report => {
                if (report.type === 'outbound-rtp' && report.kind === 'audio') {
                    packetsSent = report.packetsSent || 0;
                }
                if (report.type === 'remote-inbound-rtp' && report.kind === 'audio') {
                    packetsLost = report.packetsLost || 0;
                    roundTripTime = report.roundTripTime || 0;
                    jitter = report.jitter || 0;
                }
            });

            const lossRate = packetsSent > 0 ? (packetsLost / packetsSent * 100).toFixed(1) : 0;
            const rttMs = (roundTripTime * 1000).toFixed(0);
            const jitterMs = (jitter * 1000).toFixed(0);

            updateNetworkStatus(`RTT: ${rttMs}ms | Loss: ${lossRate}% | Jitter: ${jitterMs}ms`);

            // Adaptive bitrate: reduce if packet loss > 5%
            if (lossRate > 5) {
                adjustAudioBitrate(16000); // Reduce to 16kbps
            } else if (lossRate < 2) {
                adjustAudioBitrate(64000); // Normal 64kbps
            }
        } catch (error) {
            console.error('Stats error:', error);
        }
    }, 2000);
}

function stopStatsMonitoring() {
    if (statsInterval) {
        clearInterval(statsInterval);
        statsInterval = null;
    }
}

async function adjustAudioBitrate(bitrate) {
    if (!peerConnection) return;

    const senders = peerConnection.getSenders();
    for (const sender of senders) {
        if (sender.track?.kind === 'audio') {
            const params = sender.getParameters();
            if (!params.encodings || params.encodings.length === 0) {
                params.encodings = [{}];
            }
            params.encodings[0].maxBitrate = bitrate;

            try {
                await sender.setParameters(params);
                console.log(`🎚️ Audio bitrate set to ${bitrate / 1000}kbps`);
            } catch (error) {
                console.error('Failed to adjust bitrate:', error);
            }
        }
    }
}

// ============================================================
// User Actions
// ============================================================

async function joinRoom() {
    const roomId = roomIdInput.value.trim();

    if (!roomId) {
        alert('Please enter a room ID');
        return;
    }

    try {
        // Get microphone access
        updateCallStatus('Requesting microphone...');
        localStream = await navigator.mediaDevices.getUserMedia({
            audio: AUDIO_CONSTRAINTS,
            video: false,
        });

        createAudioVisualizer(localStream, localVisualizer);

        // Connect to signaling server
        updateConnectionStatus('Connecting...', 'connecting');
        await connectSignaling();

        // Join room
        currentRoomId = roomId;
        sendMessage({ type: 'join', roomId });

        setButtonState(true);
        await createPeerConnection();

    } catch (error) {
        console.error('Error joining room:', error);

        if (error.name === 'NotAllowedError') {
            updateCallStatus('Microphone access denied');
        } else if (error.name === 'NotFoundError') {
            updateCallStatus('No microphone found');
        } else {
            updateCallStatus(`Error: ${error.message}`);
        }
    }
}

function leaveRoom() {
    sendMessage({ type: 'leave' });

    closePeerConnection();

    if (localStream) {
        localStream.getTracks().forEach(track => track.stop());
        localStream = null;
    }

    if (socket) {
        socket.close();
        socket = null;
    }

    currentRoomId = null;
    isInitiator = false;

    updateConnectionStatus('Disconnected', 'disconnected');
    updateCallStatus('Not in call');
    updateNetworkStatus('—');
    setButtonState(false);
}

// ============================================================
// Event Listeners
// ============================================================

joinBtn.addEventListener('click', joinRoom);
leaveBtn.addEventListener('click', leaveRoom);

roomIdInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter' && !joinBtn.disabled) {
        joinRoom();
    }
});

// Handle page unload
window.addEventListener('beforeunload', () => {
    leaveRoom();
});

// Handle visibility change (tab backgrounded)
document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        console.log('Tab hidden - keeping connection alive');
    } else {
        console.log('Tab visible - checking connection');
        if (peerConnection && peerConnection.connectionState === 'disconnected') {
            attemptIceRestart();
        }
    }
});

console.log('🎙️ P2P Audio Call ready');
