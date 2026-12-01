// A stand-in for a socket.io-client socket: records emits, lets tests fire
// server events with `serverEmit`.
export function makeFakeSocket() {
  const handlers = {};
  return {
    connected: true,
    emitted: [],
    ackWith: undefined,
    on(event, fn) {
      (handlers[event] = handlers[event] || []).push(fn);
      return this;
    },
    off(event, fn) {
      handlers[event] = (handlers[event] || []).filter((h) => h !== fn);
      return this;
    },
    emit(event, payload, ack) {
      this.emitted.push([event, payload]);
      if (typeof ack === "function" && this.ackWith !== undefined) ack(this.ackWith);
      return this;
    },
    serverEmit(event, data) {
      (handlers[event] || []).slice().forEach((h) => h(data));
    },
    listenerCount(event) {
      return (handlers[event] || []).length;
    },
    connect: jest.fn(),
    disconnect: jest.fn(),
  };
}
