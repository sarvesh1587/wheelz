import React, { useState } from "react";
import { render, screen, act } from "@testing-library/react";
import { makeFakeSocket } from "../testUtils/fakeSocket";

const mockSocket = makeFakeSocket();
jest.mock("../services/socket", () => ({
  getSocket: () => mockSocket,
  watchVehicle: jest.fn(),
  unwatchVehicle: jest.fn(),
  joinRide: jest.fn(),
  leaveRide: jest.fn(),
}));

const { useSocketEvent, useVehicleWatch } = require("../hooks/useSocket");
const socketService = require("../services/socket");

function Counter() {
  const [n, setN] = useState(0);
  useSocketEvent("booking:updated", () => setN((x) => x + 1));
  return <span>updates: {n}</span>;
}

function Watcher({ id }) {
  useVehicleWatch(id);
  return null;
}

describe("useSocketEvent", () => {
  it("runs the handler on each event and stops listening on unmount", () => {
    const { unmount } = render(<Counter />);
    act(() => mockSocket.serverEmit("booking:updated", {}));
    act(() => mockSocket.serverEmit("booking:updated", {}));
    expect(screen.getByText("updates: 2")).toBeInTheDocument();
    unmount();
    expect(mockSocket.listenerCount("booking:updated")).toBe(0);
  });
});

describe("useVehicleWatch", () => {
  it("watches while mounted and switches rooms when the vehicle changes", () => {
    const { rerender, unmount } = render(<Watcher id="a" />);
    expect(socketService.watchVehicle).toHaveBeenLastCalledWith("a");
    rerender(<Watcher id="b" />);
    expect(socketService.unwatchVehicle).toHaveBeenLastCalledWith("a");
    expect(socketService.watchVehicle).toHaveBeenLastCalledWith("b");
    unmount();
    expect(socketService.unwatchVehicle).toHaveBeenLastCalledWith("b");
  });
});
