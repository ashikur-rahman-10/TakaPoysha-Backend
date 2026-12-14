const mongoose = require("mongoose");

// Cache the connection on `global` so Vercel serverless invocations reuse it.
let cached = global.__mongooseCache;
if (!cached) {
    cached = global.__mongooseCache = { conn: null, promise: null };
}

const connectDB = async () => {
    if (cached.conn) return cached.conn;
    if (!cached.promise) {
        cached.promise = mongoose.connect(process.env.MONGODB_URI, {
            bufferCommands: false,
            maxPoolSize: 5, // serverless: many small instances, keep the pool small (Atlas free = 500 connections)
            serverSelectionTimeoutMS: 8000, // fail fast with a clear error instead of hanging until Vercel times out
        });
    }
    try {
        cached.conn = await cached.promise;
    } catch (err) {
        cached.promise = null;
        throw err;
    }
    return cached.conn;
};

module.exports = connectDB;
