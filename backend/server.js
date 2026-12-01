const http = require("http");
const mongoose = require("mongoose");
require("dotenv").config();

const app = require("./app");
const socket = require("./socket");

// Log, don't die: one stray promise shouldn't restart the API for everyone.
process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", reason);
});

// ─── Database Connection & Server Start ─────────────────────────────────────
const PORT = process.env.PORT || 5000;
mongoose
  .connect(process.env.MONGO_URI || "mongodb://localhost:27017/wheelz")
  .then(() => {
    console.log("✅ MongoDB connected");
    // One HTTP server for both the REST API and Socket.IO (same port, so it
    // works on Render without extra config).
    const server = http.createServer(app);
    socket.init(server, { origin: app.get("corsOrigin") });
    server.listen(PORT, () => {
      console.log(`🚀 Wheelz API running on port ${PORT} (with Socket.IO)`);
    });
    require("./utils/overdueWatcher").startOverdueWatcher();
  })
  .catch((err) => {
    console.error("❌ MongoDB connection failed:", err.message);
    process.exit(1);
  });

