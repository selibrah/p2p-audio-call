const WebSocket = require('ws');

const PORT = 3001;
const wss = new WebSocket.Server({ port: PORT });

// Room management: roomId -> Set of { ws, id }
const rooms = new Map();

// Generate unique client ID
let clientIdCounter = 0;
function generateClientId() {
  return `client_${++clientIdCounter}_${Date.now()}`;
}

// Get or create room
function getRoom(roomId) {
  if (!rooms.has(roomId)) {
    rooms.set(roomId, new Set());
  }
  return rooms.get(roomId);
}

// Remove client from room
function removeClientFromRoom(client) {
  if (!client.roomId) return;
  
  const room = rooms.get(client.roomId);
  if (room) {
    room.delete(client);
    
    // Notify remaining peer
    room.forEach(peer => {
      if (peer.ws.readyState === WebSocket.OPEN) {
        peer.ws.send(JSON.stringify({ type: 'peer-left' }));
      }
    });
    
    // Cleanup empty room
    if (room.size === 0) {
      rooms.delete(client.roomId);
    }
  }
}

// Broadcast to other peer in room
function sendToPeer(client, message) {
  const room = rooms.get(client.roomId);
  if (!room) return;
  
  room.forEach(peer => {
    if (peer.id !== client.id && peer.ws.readyState === WebSocket.OPEN) {
      peer.ws.send(JSON.stringify(message));
    }
  });
}

wss.on('connection', (ws) => {
  const client = {
    ws,
    id: generateClientId(),
    roomId: null
  };
  
  console.log(`[${new Date().toISOString()}] Client connected: ${client.id}`);
  
  ws.on('message', (data) => {
    let message;
    try {
      message = JSON.parse(data.toString());
    } catch (e) {
      console.error('Invalid JSON:', e);
      return;
    }
    
    console.log(`[${client.id}] Received: ${message.type}`);
    
    switch (message.type) {
      case 'join': {
        const roomId = message.roomId?.trim();
        
        // Validate room ID
        if (!roomId || roomId.length > 50) {
          ws.send(JSON.stringify({ 
            type: 'error', 
            message: 'Invalid room ID' 
          }));
          return;
        }
        
        const room = getRoom(roomId);
        
        // Check if room is full (max 2 for 1:1)
        if (room.size >= 2) {
          ws.send(JSON.stringify({ 
            type: 'error', 
            message: 'Room is full' 
          }));
          return;
        }
        
        // Leave previous room if any
        removeClientFromRoom(client);
        
        // Join new room
        client.roomId = roomId;
        const isInitiator = room.size === 0;
        room.add(client);
        
        ws.send(JSON.stringify({ 
          type: 'joined', 
          isInitiator 
        }));
        
        // Notify existing peer
        if (!isInitiator) {
          sendToPeer(client, { type: 'peer-joined' });
        }
        
        console.log(`[${client.id}] Joined room: ${roomId} (initiator: ${isInitiator})`);
        break;
      }
      
      case 'offer':
      case 'answer':
      case 'ice-candidate': {
        if (!client.roomId) {
          ws.send(JSON.stringify({ 
            type: 'error', 
            message: 'Not in a room' 
          }));
          return;
        }
        
        // Relay to peer
        sendToPeer(client, message);
        break;
      }
      
      case 'leave': {
        removeClientFromRoom(client);
        console.log(`[${client.id}] Left room`);
        break;
      }
      
      default:
        console.warn(`Unknown message type: ${message.type}`);
    }
  });
  
  ws.on('close', () => {
    removeClientFromRoom(client);
    console.log(`[${client.id}] Disconnected`);
  });
  
  ws.on('error', (err) => {
    console.error(`[${client.id}] WebSocket error:`, err);
    removeClientFromRoom(client);
  });
});

console.log(`🎙️ Signaling server running on ws://localhost:${PORT}`);
