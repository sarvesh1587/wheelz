import { useEffect, useRef } from "react";
import { getSocket, watchVehicle, unwatchVehicle, joinRide, leaveRide } from "../services/socket";

// Runs `handler` for every `event` while the component is mounted. The latest
// handler is always used, so it can read fresh state without re-subscribing.
export function useSocketEvent(event, handler, enabled = true) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!enabled) return undefined;
    const s = getSocket();
    const listener = (data) => ref.current?.(data);
    s.on(event, listener);
    return () => s.off(event, listener);
  }, [event, enabled]);
}

// Follow a vehicle's availability (works for guests too).
export function useVehicleWatch(vehicleId) {
  useEffect(() => {
    if (!vehicleId) return undefined;
    watchVehicle(vehicleId);
    return () => unwatchVehicle(vehicleId);
  }, [vehicleId]);
}

// Join a ride-share seat's room (driver or passenger only; the server checks).
export function useRideRoom(requestId) {
  useEffect(() => {
    if (!requestId) return undefined;
    joinRide(requestId);
    return () => leaveRide(requestId);
  }, [requestId]);
}
