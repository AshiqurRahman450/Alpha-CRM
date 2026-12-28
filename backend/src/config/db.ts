import mongoose from 'mongoose';
import dns from 'dns';
import { config } from './index';

// Prefer IPv4 first on Windows / Node 18+ for Atlas mongodb+srv URIs
try {
  if ((dns as any).setDefaultResultOrder) {
    (dns as any).setDefaultResultOrder('ipv4first');
  }
} catch {
  // Ignore if unsupported
}

let isConnected = false;

export async function connectDB(): Promise<typeof mongoose> {
  if (isConnected) {
    return mongoose;
  }

  // 1. Try connecting to configured MongoDB Atlas / custom URI
  // Try system DNS first (fastest on most networks), then retry with Google/Cloudflare DNS if SRV lookup fails.
  if (config.mongoUri) {
    const maskedUri = config.mongoUri.replace(/:([^:@]+)@/, ':****@');
    const atlasOptions = {
      serverSelectionTimeoutMS: 15000,
      connectTimeoutMS: 15000,
      maxPoolSize: 25,
      minPoolSize: 5,
      socketTimeoutMS: 45000,
      compressors: ['zlib' as const],
    };

    const originalServers = (() => {
      try {
        return dns.getServers();
      } catch {
        return [];
      }
    })();

    const dnsAttempts: Array<{ label: string; servers: string[] | null }> = [
      { label: 'system DNS', servers: null },
      { label: 'public DNS (8.8.8.8 / 1.1.1.1)', servers: ['8.8.8.8', '1.1.1.1'] },
    ];

    let lastAtlasError: any = null;
    for (const attempt of dnsAttempts) {
      try {
        if (attempt.servers) {
          try {
            dns.setServers(attempt.servers);
          } catch {}
        } else if (originalServers.length > 0) {
          try {
            dns.setServers(originalServers);
          } catch {}
        }

        console.log(`[DB] Attempting connection to MongoDB Atlas (${attempt.label}): ${maskedUri}`);
        const conn = await mongoose.connect(config.mongoUri, atlasOptions);
        isConnected = true;
        console.log(`[DB] Successfully connected to MongoDB Atlas (${attempt.label})!`);
        return conn;
      } catch (err: any) {
        lastAtlasError = err;
        console.warn(`[DB] MongoDB Atlas attempt failed (${attempt.label}): ${err.message}`);
        try {
          if (mongoose.connection.readyState !== 0) {
            await mongoose.disconnect();
          }
        } catch {}
      }
    }

    if (lastAtlasError) {
      console.warn(`\n[DB] -------------------------------------------------------------`);
      console.warn(`[DB] MongoDB Atlas connection failed after retries: ${lastAtlasError.message}`);
      if (
        lastAtlasError.message.includes('Could not connect to any servers') ||
        lastAtlasError.message.includes('whitelist')
      ) {
        console.warn(`[DB] IMPORTANT: Your current IP address is likely not whitelisted in MongoDB Atlas.`);
        console.warn(`[DB] Go to: MongoDB Atlas Dashboard -> Security -> Network Access -> Add IP Address.`);
        console.warn(`[DB] Add your current IP or allow access from anywhere (0.0.0.0/0).`);
      }
      console.warn(`[DB] Falling back to local/in-memory instance for seamless development...`);
      console.warn(`[DB] -------------------------------------------------------------\n`);
    }
  }

  // 2. Try local MongoDB service if available
  try {
    const localUri = 'mongodb://127.0.0.1:27017/alpha_crm';
    const conn = await mongoose.connect(localUri, {
      serverSelectionTimeoutMS: 2000,
    });
    isConnected = true;
    console.log(`[DB] Connected to local MongoDB at ${localUri}`);
    return conn;
  } catch (err) {
    // 3. Fallback to embedded in-memory MongoDB
    console.log('[DB] Starting in-memory MongoDB instance for seamless zero-config local run...');
    try {
      const { MongoMemoryServer } = await import('mongodb-memory-server');
      const mongod = await MongoMemoryServer.create();
      const uri = mongod.getUri();
      const conn = await mongoose.connect(uri);
      isConnected = true;
      console.log(`[DB] Embedded in-memory MongoDB initialized at ${uri}`);
      return conn;
    } catch (innerErr: any) {
      console.error('[DB] Failed to initialize embedded MongoDB:', innerErr.message);
      throw innerErr;
    }
  }
}

export async function disconnectDB(): Promise<void> {
  if (isConnected) {
    await mongoose.disconnect();
    isConnected = false;
  }
}
