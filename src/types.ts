/**
 * Core types for OpenClaude
 */

export interface OpenClaudeConfig {
  telegram: TelegramConfig;
  claude: ClaudeConfig;
  security: SecurityConfig;
  scheduler: SchedulerConfig;
  health: HealthConfig;
  logging: LoggingConfig;
  paths: PathsConfig;
}

export interface TelegramConfig {
  botToken: string;
  allowedUserIds: number[];
}

export interface ClaudeConfig {
  cliPath: string;
  model: string | null;
  maxConcurrentSessions: number;
  sessionTimeoutMinutes: number;
  defaultArgs: string[];
}

export interface SecurityConfig {
  allowedUserIds: number[];
  quietHours: QuietHours | null;
}

export interface QuietHours {
  start: string; // HH:MM
  end: string; // HH:MM
}

export interface SchedulerConfig {
  tasks: ScheduledTask[];
}

export interface ScheduledTask {
  name: string;
  cron: string;
  prompt: string;
  agent: string | null;
  enabled: boolean;
}

export interface HealthConfig {
  checkIntervalMinutes: number;
  reportCron: string | null;
}

export interface LoggingConfig {
  level: "debug" | "info" | "warn" | "error";
  directory: string;
  maxFiles: number;
  maxSizeMb: number;
}

export interface PathsConfig {
  dataDir: string;
  memoryDir: string;
  logsDir: string;
  sessionsDir: string;
}

export interface Session {
  id: string;
  userId: number;
  chatId: number;
  claudeSessionId: string | null;
  lastActivity: number;
  messageCount: number;
  isActive: boolean;
}

export interface MemoryEntry {
  key: string;
  value: string;
  updatedAt: string;
  source: string;
}

export interface HealthReport {
  timestamp: string;
  claudeCli: HealthStatus;
  telegramBot: HealthStatus;
  system: SystemStats;
  sessions: SessionStats;
}

export interface HealthStatus {
  ok: boolean;
  message: string;
  latencyMs: number | null;
}

export interface SystemStats {
  platform: string;
  hostname: string;
  uptime: number;
  memoryUsedPercent: number;
  memoryTotalGb: number;
  diskUsedPercent: number;
  loadAverage: number[];
}

export interface SessionStats {
  active: number;
  total: number;
  oldestActiveMinutes: number | null;
}

export interface ClaudeResponse {
  text: string;
  sessionId: string | null;
  durationMs: number;
  error: string | null;
}

export interface DaemonStatus {
  running: boolean;
  pid: number | null;
  uptime: number | null;
  startedAt: string | null;
}
