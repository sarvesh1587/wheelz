import React from "react";
import { render, act } from "@testing-library/react";
import { makeFakeSocket } from "../testUtils/fakeSocket";

const mockSocket = makeFakeSocket();
let mockUser = null;

jest.mock("../services/socket", () => ({ getSocket: () => mockSocket }));
jest.mock("../context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("react-hot-toast", () => {
  const toast = jest.fn();
  toast.success = jest.fn();
  toast.error = jest.fn();
  return { __esModule: true, default: toast };
});

const toast = require("react-hot-toast").default;
const LiveUpdates = require("../components/common/LiveUpdates").default;

beforeEach(() => {
  jest.clearAllMocks();
});

it("tells a customer their payment was confirmed", () => {
  mockUser = { _id: "u1", role: "customer" };
  render(<LiveUpdates />);
  act(() => mockSocket.serverEmit("booking:updated", { _id: "b1", bookingRef: "WLZ-1", reason: "paid" }));
  expect(toast.success).toHaveBeenCalledWith("Payment confirmed for WLZ-1", expect.anything());
});

it("tells a vendor about a new booking", () => {
  mockUser = { _id: "v1", role: "vendor" };
  render(<LiveUpdates />);
  act(() => mockSocket.serverEmit("booking:updated", { _id: "b2", bookingRef: "WLZ-2", reason: "created" }));
  expect(toast).toHaveBeenCalledWith("New booking WLZ-2", expect.anything());
});

it("shows admins payment alerts but not customers", () => {
  mockUser = { _id: "u1", role: "customer" };
  const { unmount } = render(<LiveUpdates />);
  act(() => mockSocket.serverEmit("payment:received", { bookingRef: "WLZ-3", amount: 2500 }));
  expect(toast.success).not.toHaveBeenCalled();
  unmount();

  mockUser = { _id: "a1", role: "admin" };
  render(<LiveUpdates />);
  act(() => mockSocket.serverEmit("payment:received", { bookingRef: "WLZ-3", amount: 2500 }));
  expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("WLZ-3"));
});

it("ignores events when nobody is signed in", () => {
  mockUser = null;
  render(<LiveUpdates />);
  act(() => mockSocket.serverEmit("payment:failed", { reason: "x" }));
  expect(toast.error).not.toHaveBeenCalled();
});
