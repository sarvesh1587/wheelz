import { makeFakeSocket } from "../testUtils/fakeSocket";

let mockSocket;
jest.mock("socket.io-client", () => ({
  io: jest.fn(() => mockSocket),
}));

describe("services/socket", () => {
  let mod;
  beforeEach(() => {
    jest.resetModules();
    mockSocket = makeFakeSocket();
    process.env.REACT_APP_API_URL = "https://api.example.com/api";
    mod = require("../services/socket");
  });

  it("connects to the API host without the /api suffix", () => {
    const { io } = require("socket.io-client");
    mod.getSocket();
    expect(mod.SOCKET_URL).toBe("https://api.example.com");
    expect(io).toHaveBeenCalledWith("https://api.example.com", expect.objectContaining({ auth: expect.any(Function) }));
  });

  it("sends the saved token when it connects", () => {
    const { io } = require("socket.io-client");
    localStorage.setItem("wheelz_token", "tok123");
    mod.getSocket();
    const { auth } = io.mock.calls[io.mock.calls.length - 1][1];
    const cb = jest.fn();
    auth(cb);
    expect(cb).toHaveBeenCalledWith({ token: "tok123" });
  });

  it("joins a vehicle room once however many components watch it, and leaves after the last", () => {
    mod.watchVehicle("v1");
    mod.watchVehicle("v1");
    expect(mockSocket.emitted.filter(([e]) => e === "vehicle:watch")).toHaveLength(1);
    mod.unwatchVehicle("v1");
    expect(mockSocket.emitted.filter(([e]) => e === "vehicle:unwatch")).toHaveLength(0);
    mod.unwatchVehicle("v1");
    expect(mockSocket.emitted.filter(([e]) => e === "vehicle:unwatch")).toHaveLength(1);
  });

  it("re-joins its rooms after a reconnect", () => {
    mod.watchVehicle("v9");
    mod.joinRide("r7");
    mockSocket.emitted = [];
    mockSocket.serverEmit("connect");
    expect(mockSocket.emitted).toEqual(expect.arrayContaining([["vehicle:watch", "v9"], ["ride:join", "r7"]]));
  });

  it("reports false for a location fix while disconnected, so the caller falls back to HTTP", async () => {
    mod.getSocket();
    mockSocket.connected = false;
    await expect(mod.sendRideLocation({ requestId: "r1", latitude: 1, longitude: 2 })).resolves.toBe(false);
    mockSocket.connected = true;
    mockSocket.ackWith = { ok: true };
    await expect(mod.sendRideLocation({ requestId: "r1", latitude: 1, longitude: 2 })).resolves.toBe(true);
  });
});
