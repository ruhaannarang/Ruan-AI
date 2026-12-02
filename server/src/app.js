import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { config } from './config/index.js';
import healthRoutes from './routes/healthRoutes.js';
import chatRoutes from './routes/chatRoutes.js';
import authRoutes from './routes/authRoutes.js';
import voiceRoutes from './routes/voiceRoutes.js';
import imageRoutes from './routes/imageRoutes.js';
import actionRoutes from './routes/actionRoutes.js';
import integrationRoutes from './routes/integrationRoutes.js';
import { errorHandler } from './middleware/errorHandler.js';
import { mcpClientManager } from './mcp/mcpClientManager.js';

const app = express();

// Security: Bind CORS strictly to configured local client URL
app.use(
  cors({
    origin: [config.clientUrl, 'http://127.0.0.1:5173', 'http://localhost:5173'],
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: true
  })
);

// Body and Cookie parsers (Support up to 50MB for image & document payloads)
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));
app.use(cookieParser());

// Request logging in development
if (config.nodeEnv === 'development') {
  app.use((req, res, next) => {
    console.log(`[Express] ${req.method} ${req.url}`);
    next();
  });
}

// Mount core endpoints
app.use('/api/health', healthRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/voice', voiceRoutes);
app.use('/api/image', imageRoutes);
app.use('/api/actions', actionRoutes);
app.use('/api/integrations', integrationRoutes);

// Fallback 404 handler
app.use((req, res) => {
  res.status(404).json({
    error: {
      message: `Endpoint ${req.method} ${req.originalUrl} not found`,
      code: 'ROUTE_NOT_FOUND',
      details: null
    }
  });
});

// Centralized error handler
app.use(errorHandler);

// Start server on local loopback interface
const server = app.listen(config.port, config.host, () => {
  console.log(`[Ruan-Server] Running on http://${config.host}:${config.port}`);
  console.log(`[Ruan-Server] Environment: ${config.nodeEnv}`);
  console.log(`[Ruan-Server] Health check: http://${config.host}:${config.port}/api/health`);
});

process.on('SIGINT', async () => {
  await mcpClientManager.close();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  await mcpClientManager.close();
  process.exit(0);
});

export { server };
export default app;
