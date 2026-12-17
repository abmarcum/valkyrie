# Valkyrie QA Runner & Model Context Protocol (MCP) Server

The QA Runner (`@valkyrie/qa-runner`) is an isolated multi-language verification daemon and Model Context Protocol (MCP) server. It syncs generated workspaces from the Orchestrator, preserves substantive developer-written unit tests, executes native compilers and test suites across 6 languages, and reports structured pass/fail outcomes back to drive Valkyrie's self-healing loop.

---

## Core Verification Workflow

1. **Authenticated Workspace Sync**: Authenticates to the Orchestrator using `x-valkyrie-qa-key` (`ORCHESTRATOR_INTERNAL_SECRET`), downloads workspace files, and writes them safely into `apps/qa-runner/sandbox/<project-id>` (with symlink and path-traversal guards).
2. **Startup Safeguard**: Spawns the application entry point briefly in an isolated environment to catch immediate boot crashes or missing runtime dependencies.
3. **Developer Test Preservation + AI Assertion Augmentation**: Detects and runs substantive unit tests authored by the Developer Agent rather than blindly overwriting them; supplements missing coverage via the Orchestrator's LLM proxy (`/api/projects/:id/llm`) when needed.
4. **Universal 6-Language Execution**:
   - **Go**: `go test -v ./...`
   - **TypeScript / Node.js**: `npm test` / `tsc --noEmit` / `node`
   - **Python**: `python -m unittest` / `pytest` / `uv run`
   - **Java**: `mvn test` / `javac`
   - **C++**: `cmake -B build && cmake --build build && ctest` / `g++`
   - **C#**: `dotnet test` / `dotnet build`
5. **Structured Reporting & Self-Healing**: Submits stdout, stderr, and pass/fail status to `POST /api/projects/:id/qa-report`. Passing runs update the Verification Scorecard and trigger SRE IaC generation; failing runs trigger surgical Developer Agent repair loops.

---

## CLI & MCP Usage

### Environment Variables
- `ORCHESTRATOR_URL`: Base URL of the Fastify orchestrator (default `http://localhost:4000`).
- `ORCHESTRATOR_INTERNAL_SECRET`: Shared internal daemon secret sent via `x-valkyrie-qa-key` (must match the orchestrator).

### Run One-Off Project Verification
```bash
npm run start -w @valkyrie/qa-runner -- --project <project-id>
```

### Run as Global Polling Daemon
Polls `/api/projects/pending-qa` continuously and verifies any project entering `QA_LOOP`:
```bash
npm run start -w @valkyrie/qa-runner
```

### Start as stdio Model Context Protocol (MCP) Server
Allows MCP-compatible clients (Cursor, Claude Desktop, IDE agents) to inspect, edit, and verify Valkyrie sandboxes directly:
```bash
npm run start -w @valkyrie/qa-runner -- --mcp
```

#### Exposed MCP Tools
| Tool | Inputs | Description |
| :--- | :--- | :--- |
| `run_qa_tests` | `projectId` | Downloads workspace, runs native compiler/test suite, and submits QA report to the orchestrator. |
| `verify_app_startup` | `projectId` | Launches the application entry point briefly to verify clean startup and capture diagnostics. |
| `list_files` | `projectId` | Lists files inside the project sandbox (blocking `.git` and symlinks). |
| `read_file` | `projectId`, `path`, optional `startLine`/`endLine` | Reads bounded line-numbered slices of a sandbox file safely. |
| `edit_file` | `projectId`, `path`, `oldText`, `newText` | Applies a unique surgical search-and-replace edit inside the sandbox. |

---

## Containerized Execution (Docker)

The QA Runner container (`apps/qa-runner/Dockerfile`) bundles toolchains for Go, Java, C++, .NET 8, Python, and Node.js and runs as a **non-root user**.

```bash
# Build from monorepo root
docker build -f apps/qa-runner/Dockerfile -t valkyrie-qa-runner:latest .

# Run as continuous multi-project daemon
docker run -d \
  --name valkyrie-qa-runner \
  --restart unless-stopped \
  -e ORCHESTRATOR_URL=https://valkyrie-api.yourdomain.com \
  -e ORCHESTRATOR_INTERNAL_SECRET="$ORCHESTRATOR_INTERNAL_SECRET" \
  valkyrie-qa-runner:latest

# Or target a single project one-off
docker run --rm \
  -e ORCHESTRATOR_URL=https://valkyrie-api.yourdomain.com \
  -e ORCHESTRATOR_INTERNAL_SECRET="$ORCHESTRATOR_INTERNAL_SECRET" \
  valkyrie-qa-runner:latest --project <project-id>
```
