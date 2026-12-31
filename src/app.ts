import { rateLimit } from "./middlewares/rateLimit.middleware";
import { trackMediaUploads } from './middlewares/mediaUploads.middleware';
import cors from "cors";
import express from "express";
import { globalErrorHandler } from "./middlewares/globalErrorHandler";
import { notFound } from "./middlewares/notFound";
import router from "./routes";
import config from "./config/config";
import { fileDeliveryReplacer } from "./utils/mediaDelivery";
import { signFileDownload } from "./utils/cloudinary";
import { linkChildPage } from "./utils/linkChild";
const app = express();
// nginx runs on this host. Trusting only loopback gives rate limits the real
// client IP; otherwise every user shares one login / password-reset allowance.
app.set("trust proxy", "loopback");
app.set("json replacer", fileDeliveryReplacer(config.cloudinary.cloudName, signFileDownload));

// When credentials are required, browsers reject wildcard origins (`*`).
// Reflect the request origin instead so credentials can be used safely.
const allowedOrigins = [
  "http://localhost:5000",
  "http://localhost:3001",
  "http://localhost:3000",
  "http://127.0.0.1:5500",
  "https://admin.classpulse.info",
];

const corsOptions = {
  origin: function (origin: string | undefined, callback: any) {
    // allow requests with no origin (like mobile apps / postman)
    if (!origin) return callback(null, true);
    const envOrigin = process.env.CORS_ORIGIN;
    if (allowedOrigins.includes(origin) || (envOrigin && origin === envOrigin)) {
      callback(null, true);
    } else {
      callback(new Error("CORS not allowed"));
    }
  },
  methods: ["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE", "OPTIONS"],
  credentials: true,
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "X-Requested-With",
    "Accept",
    "Origin",
  ],
  exposedHeaders: ["set-cookie"],
  optionsSuccessStatus: 200,
};
app.use(cors(corsOptions));
app.use(express.json({ limit: "1mb" }));
app.use("/api/v1", rateLimit(300));

app.use((req, res, next) => {
  next();
});

app.use(express.static("public"));

// app.get('/', (_req, res) => {
//   res.json({ success: true, message: 'Opalmer API is running' })
// })
app.get("/health", (_req, res) => {
  res.json({
    success: true,
    message: "Opalmer API is running",
    uptime: process.uptime(),
  });
});

// "Open in AchieverPlus" landing page linked from the guardian invitation
// email (public, root-mounted like /health; hands off to achieverplus://).
app.get("/link-child", rateLimit(30), linkChildPage);

app.use("/api/v1", trackMediaUploads, router);

app.use(notFound as never);
app.use(globalErrorHandler);

export default app;
