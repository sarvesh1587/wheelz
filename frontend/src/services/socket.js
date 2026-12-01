// One Socket.IO connection for the whole app, to the same server as the API.
// It signs in with the saved token, and re-joins its rooms after a reconnect
// (the free Render server sleeps and drops connections).
import { io } from "socket.io-client";

const API_BASE = process.env.REACT_APP_API_URL || "https://wheelz-ldq2.onrender.com/api";
export const SOCKET_URL = process.env.REACT_APP_SOCKET_URL || API_BASE.replace(/\/api\/?$/, "");

let socket = null;
const watchedVehicles = new Map(); // vehicleId -> how many components watch it
const rideRooms = new Map(); // requestId -> count

const getToken = () => {
  try {
    return localStorage.getItem("wheelz_token");
  } catch {
    return null;
  }
};

export function getSocket() {
  if (socket) return socket;
  socket = io(SOCKET_URL, {
    // Read the token on every (re)connect, so login/logout take effect.
    auth: (cb) => cb({ token: getToken() }),
    transports: ["websocket", "polling"],
    reconnectionDelayMax: 10000,
  });
  socket.on("connect", () => {
    watchedVehicles.forEach((_, id) => socket.emit("vehicle:watch", id));
    rideRooms.forEach((_, id) => socket.emit("ride:join", id));
  });
  return socket;
}

// After login or logout: reconnect so the server sees the new user.
export function refreshSocketAuth() {
  if (!socket) return;
  socket.disconnect();
  socket.connect();
}

export function disconnectSocket() {
  if (socket) socket.disconnect();
  socket = null;
}

function addRef(map, id) {
  const n = map.get(id) || 0;
  map.set(id, n + 1);
  return n === 0;
}
function dropRef(map, id) {
  const n = (map.get(id) || 0) - 1;
  if (n <= 0) map.delete(id);
  else map.set(id, n);
  return n <= 0;
}

export function watchVehicle(id) {
  if (id && addRef(watchedVehicles, id)) getSocket().emit("vehicle:watch", id);
}
export function unwatchVehicle(id) {
  if (id && dropRef(watchedVehicles, id) && socket) socket.emit("vehicle:unwatch", id);
}
export function joinRide(id) {
  if (id && addRef(rideRooms, id)) getSocket().emit("ride:join", id);
}
export function leaveRide(id) {
  if (id && dropRef(rideRooms, id) && socket) socket.emit("ride:leave", id);
}

// Sends a GPS fix over the socket. Resolves false if not connected or refused,
// so the caller can fall back to the REST endpoint.
export function sendRideLocation(payload) {
  const s = getSocket();
  if (!s.connected) return Promise.resolve(false);
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), 5000);
    s.emit("ride:location", payload, (res) => {
      clearTimeout(t);
      resolve(Boolean(res?.ok));
    });
  });
}

export const isSocketConnected = () => Boolean(socket?.connected);
