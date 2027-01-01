import type {
  BackendAttachment,
  BackendPermissionResponse,
  ConnectionState,
  CreateAgentOptions,
  FetchAgentsOptions,
  FetchAgentTimelineOptions,
  WriterBackend,
} from "../types";
import { CodexEvents, uniqueCodexMessageId } from "./events";
import { CodexFiles } from "./files";
import { CodexSessions } from "./sessions";
import { CodexTransport, type CodexConnectionOptions } from "./transport";

/** All Codex app-server protocol details stay behind the WriterBackend contract. */
export class CodexBackend implements WriterBackend {
  readonly kind = "codex" as const;
  readonly transport: CodexTransport;
  readonly sessions: CodexSessions;
  private readonly events: CodexEvents;
  private readonly files: CodexFiles;

  constructor(options: CodexConnectionOptions) {
    this.transport = new CodexTransport(options);
    this.sessions = new CodexSessions(this.transport);
    this.events = new CodexEvents(this.transport, this.sessions);
    this.files = new CodexFiles(this.transport);
  }

  async connect(): Promise<void> {
    await this.transport.connect();
  }

  async close(): Promise<void> {
    this.events.close();
    await this.transport.close();
  }

  setReconnectEnabled(enabled: boolean): void {
    this.transport.setReconnectEnabled(enabled);
  }

  getConnectionState(): ConnectionState {
    return this.transport.getConnectionState();
  }

  subscribeConnectionStatus(listener: (state: ConnectionState) => void): () => void {
    return this.transport.subscribeConnectionStatus(listener);
  }

  getLastServerInfoMessage(): { version: string | null } | null {
    return this.transport.getLastServerInfoMessage();
  }

  fetchWorkspaces() {
    return this.sessions.fetchWorkspaces();
  }

  async fetchDefaultDirectory(): Promise<string | null> {
    const codexHome = this.transport.getCodexHome();
    if (!codexHome) return "/";
    const trimmed = codexHome.replace(/\/+$/, "");
    const index = trimmed.lastIndexOf("/");
    if (index <= 0) return "/";
    return trimmed.slice(0, index) || "/";
  }

  fetchAgents(options?: FetchAgentsOptions) {
    return this.sessions.fetchAgents(options);
  }

  async fetchAgent(id: string) {
    const result = await this.sessions.fetchAgent(id);
    if (result) this.events.track(id);
    return result;
  }

  async createAgent(options: CreateAgentOptions) {
    const agent = await this.sessions.createAgent(options);
    this.events.track(agent.id);
    this.events.publishAgent(agent.id);
    return this.sessions.getAgent(agent.id) ?? agent;
  }

  async archiveAgent(id: string): Promise<void> {
    await this.sessions.archiveAgent(id);
    this.events.publishAgent(id);
  }

  async renameAgent(id: string, title: string): Promise<void> {
    await this.sessions.renameAgent(id, title);
    this.events.publishAgent(id);
  }

  cancelAgent(id: string): Promise<void> {
    return this.events.cancel(id);
  }

  async setAgentModel(id: string, model: string | null): Promise<void> {
    this.sessions.setAgentModel(id, model);
    this.events.publishAgent(id);
  }

  createMessageId(): string {
    return uniqueCodexMessageId();
  }

  sendAgentMessage(
    id: string,
    text: string,
    options?: { messageId?: string; attachments?: BackendAttachment[] },
  ): Promise<void> {
    return this.events.sendMessage(id, text, options?.messageId, options?.attachments);
  }

  fetchAgentTimeline(id: string, options?: FetchAgentTimelineOptions) {
    return this.events.fetchTimeline(id, options);
  }

  setActiveAgent(_id: string | null): void {
    // Codex file access is host-scoped, like OpenCode.
  }

  listDirectory(cwd: string, path: string) {
    return this.files.listDirectory(cwd, path);
  }

  readFile(cwd: string, path: string) {
    return this.files.readFile(cwd, path);
  }

  writeTextFile(cwd: string, path: string, text: string) {
    return this.files.writeTextFile(cwd, path, text);
  }

  writeBinaryFile(cwd: string, path: string, bytes: Uint8Array) {
    return this.files.writeBinaryFile(cwd, path, bytes);
  }

  createDirectory(cwd: string, path: string) {
    return this.files.createDirectory(cwd, path);
  }

  getProvidersSnapshot() {
    return this.sessions.snapshotProviders();
  }

  respondToPermission(id: string, requestId: string, response: BackendPermissionResponse): Promise<void> {
    return this.events.respondToPermission(id, requestId, response);
  }

  onAgentStream: WriterBackend["onAgentStream"] = (listener) => this.events.onAgentStream(listener);
  onAgentUpdate: WriterBackend["onAgentUpdate"] = (listener) => this.events.onAgentUpdate(listener);
  onPermissionRequest: WriterBackend["onPermissionRequest"] = (listener) => this.events.onPermissionRequest(listener);
}
