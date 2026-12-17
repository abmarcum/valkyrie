import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import {
  downloadWorkspaceFiles,
  generateAIAssertions,
  verifyApplicationStartup,
  sendReport,
  validateTestScriptSafety,
  isSubstantiveTestFile,
  isValidProjectId,
  resolveSafePath,
  buildSafeSandboxEnv,
  detectUv,
  detectPythonBinary
} from "./index";

// Helper to log debug info to stderr so it doesn't corrupt stdout JSON-RPC channel
function debugLog(message: string) {
  process.stderr.write(`[MCP Server Debug] ${message}\n`);
}

const MAX_STDIN_BUFFER_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_MCP_READ_CHARS = 32_000;
const MAX_MCP_FILE_BYTES = 512 * 1024;

function isGitInternalPath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, "/").replace(/^\.\/+/, "");
  return normalized === ".git" || normalized.startsWith(".git/") || normalized.includes("/.git/");
}

export function startMcpServer() {
  debugLog("Starting Valkyrie QA Runner MCP Server over stdio...");

  let buffer = "";

  process.stdin.on("data", (chunk) => {
    buffer += chunk.toString();
    if (Buffer.byteLength(buffer, "utf-8") > MAX_STDIN_BUFFER_BYTES) {
      debugLog("Incoming JSON-RPC stdin buffer exceeded 2 MB limit; clearing malformed buffer.");
      buffer = "";
      sendResponse(null, undefined, { code: -32600, message: "Request exceeds maximum buffer size." });
      return;
    }
    let lineEndIndex;
    while ((lineEndIndex = buffer.indexOf("\n")) !== -1) {
      const line = buffer.substring(0, lineEndIndex).trim();
      buffer = buffer.substring(lineEndIndex + 1);
      if (line) {
        handleRawRequest(line);
      }
    }
  });

  process.stdin.on("end", () => {
    debugLog("process.stdin stream ended, exiting MCP Server.");
    process.exit(0);
  });
}

function sendResponse(id: number | string | null, result?: any, error?: any) {
  const payload: any = {
    jsonrpc: "2.0",
    id
  };
  if (error) {
    payload.error = error;
  } else {
    payload.result = result;
  }
  process.stdout.write(JSON.stringify(payload) + "\n");
}

async function handleRawRequest(line: string) {
  try {
    const request = JSON.parse(line);
    if (request.jsonrpc !== "2.0") {
      return; // Ignore non-JSON-RPC
    }

    const { method, params, id } = request;
    debugLog(`Received request: ${method} (id: ${id})`);

    switch (method) {
      case "initialize":
        sendResponse(id, {
          protocolVersion: "2024-11-05",
          capabilities: {
            tools: {}
          },
          serverInfo: {
            name: "valkyrie-qa-runner",
            version: "1.0.0"
          }
        });
        break;

      case "initialized":
        // Client confirms initialization, no response needed
        break;

      case "ping":
        sendResponse(id, {});
        break;

      case "tools/list":
        sendResponse(id, {
          tools: [
            {
              name: "run_qa_tests",
              description: "Runs AI-driven QA tests for a specific project. Downloads files, executes startup checks, creates unit/integration assertions, executes them, logs outputs, and reports back to the central orchestrator.",
              inputSchema: {
                type: "object",
                properties: {
                  projectId: {
                    type: "string",
                    description: "The project ID (e.g. proj-1783693830508) to execute tests for."
                  }
                },
                required: ["projectId"]
              }
            },
            {
              name: "verify_app_startup",
              description: "Attempts to execute the application main entrypoint (Node/Python) for 2.5 seconds to ensure it boots without throwing exceptions.",
              inputSchema: {
                type: "object",
                properties: {
                  projectId: {
                    type: "string",
                    description: "The project ID to verify startup behavior for."
                  }
                },
                required: ["projectId"]
              }
            },
            {
              name: "list_files",
              description: "List files inside the local sandbox workspace for a project.",
              inputSchema: {
                type: "object",
                properties: {
                  projectId: { type: "string", description: "The project ID." }
                },
                required: ["projectId"]
              }
            },
            {
              name: "read_file",
              description: "Read a file inside the project's sandbox workspace with optional line range.",
              inputSchema: {
                type: "object",
                properties: {
                  projectId: { type: "string", description: "The project ID." },
                  path: { type: "string", description: "Relative path inside sandbox." },
                  startLine: { type: "number", description: "Optional 1-based start line." },
                  endLine: { type: "number", description: "Optional 1-based end line." }
                },
                required: ["projectId", "path"]
              }
            },
            {
              name: "edit_file",
              description: "Apply a surgical search-and-replace edit to a file in the project's sandbox workspace.",
              inputSchema: {
                type: "object",
                properties: {
                  projectId: { type: "string", description: "The project ID." },
                  path: { type: "string", description: "Relative path inside sandbox." },
                  oldText: { type: "string", description: "Exact existing substring to replace." },
                  newText: { type: "string", description: "Replacement text." }
                },
                required: ["projectId", "path", "oldText", "newText"]
              }
            }
          ]
        });
        break;

      case "tools/call":
        const { name, arguments: args } = params || {};
        try {
          const result = await handleToolCall(name, args);
          sendResponse(id, result);
        } catch (toolErr: any) {
          sendResponse(id, undefined, {
            code: -32603,
            message: toolErr.message || "Internal error during tool call execution."
          });
        }
        break;

      default:
        sendResponse(id, undefined, {
          code: -32601,
          message: `Method not found: ${method}`
        });
        break;
    }
  } catch (err: any) {
    debugLog(`JSON-RPC parsing error: ${err.message}`);
  }
}

async function handleToolCall(name: string, args: any): Promise<any> {
  const projectId = args?.projectId;
  if (!projectId) {
    throw new Error("Missing required argument: projectId");
  }
  if (!isValidProjectId(projectId)) {
    throw new Error("Invalid projectId format. Only alphanumeric, '_' and '-' characters are allowed.");
  }

  debugLog(`Executing tool call: ${name} for project ${projectId}`);

  const sandboxRoot = path.resolve(__dirname, "../sandbox");
  const sandboxDir = resolveSafePath(sandboxRoot, projectId);
  if (!sandboxDir) {
    throw new Error("Invalid sandbox path.");
  }

  const writeFilesSafely = (files: Array<{ name: string; content: string }>) => {
    fs.mkdirSync(sandboxDir, { recursive: true });
    for (const file of files) {
      const filePath = resolveSafePath(sandboxDir, file.name);
      if (!filePath) {
        debugLog(`Skipping unsafe file path: ${file.name}`);
        continue;
      }
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, file.content);
    }
  };

  if (name === "list_files") {
    if (!fs.existsSync(sandboxDir)) {
      const files = await downloadWorkspaceFiles(projectId);
      writeFilesSafely(files);
    }
    const collected: string[] = [];
    const walk = (dir: string, relBase: string) => {
      for (const entry of fs.readdirSync(dir)) {
        if (entry === ".git" || entry === "node_modules" || entry === "build") continue;
        const full = path.join(dir, entry);
        const rel = relBase ? `${relBase}/${entry}` : entry;
        const st = fs.lstatSync(full);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) walk(full, rel);
        else if (st.isFile()) collected.push(`${rel} (${st.size} bytes)`);
      }
    };
    if (fs.existsSync(sandboxDir)) walk(sandboxDir, "");
    return {
      content: [{ type: "text", text: collected.join("\n") || "(empty sandbox)" }],
      isError: false
    };
  }

  if (name === "read_file") {
    const relPath = String(args?.path || "").trim();
    if (!relPath || isGitInternalPath(relPath)) {
      return { content: [{ type: "text", text: `Invalid path: ${relPath}` }], isError: true };
    }
    const safeFile = resolveSafePath(sandboxDir, relPath);
    if (!safeFile || !fs.existsSync(safeFile)) {
      return { content: [{ type: "text", text: `File not found or invalid path: ${relPath}` }], isError: true };
    }
    const st = fs.lstatSync(safeFile);
    if (!st.isFile()) {
      return { content: [{ type: "text", text: `Path is not a regular file: ${relPath}` }], isError: true };
    }
    const lines = fs.readFileSync(safeFile, "utf-8").split(/\r?\n/);
    const start = Math.max(1, Number(args?.startLine) || 1);
    const end = Math.min(lines.length, Number(args?.endLine) || Math.min(lines.length, start + 249));
    let slice = lines.slice(start - 1, end).map((l, idx) => `${start + idx}: ${l}`).join("\n");
    if (slice.length > MAX_MCP_READ_CHARS) {
      slice = slice.slice(0, MAX_MCP_READ_CHARS) + "\n...[truncated]";
    }
    return { content: [{ type: "text", text: slice }], isError: false };
  }

  if (name === "edit_file") {
    const relPath = String(args?.path || "").trim();
    const oldText = String(args?.oldText || "");
    const newText = String(args?.newText || "");
    if (!relPath || isGitInternalPath(relPath)) {
      return { content: [{ type: "text", text: `Invalid path: ${relPath}` }], isError: true };
    }
    const safeFile = resolveSafePath(sandboxDir, relPath);
    if (!safeFile || !fs.existsSync(safeFile)) {
      return { content: [{ type: "text", text: `File not found or invalid path: ${relPath}` }], isError: true };
    }
    const st = fs.lstatSync(safeFile);
    if (!st.isFile()) {
      return { content: [{ type: "text", text: `Path is not a regular file: ${relPath}` }], isError: true };
    }
    if (!oldText) {
      return { content: [{ type: "text", text: "oldText must be non-empty" }], isError: true };
    }
    const current = fs.readFileSync(safeFile, "utf-8");
    const firstIdx = current.indexOf(oldText);
    if (firstIdx === -1 || current.indexOf(oldText, firstIdx + 1) !== -1) {
      return { content: [{ type: "text", text: `oldText must match uniquely in ${relPath}` }], isError: true };
    }
    const updated = current.slice(0, firstIdx) + newText + current.slice(firstIdx + oldText.length);
    if (Buffer.byteLength(updated, "utf-8") > MAX_MCP_FILE_BYTES) {
      return { content: [{ type: "text", text: `Resulting file exceeds ${MAX_MCP_FILE_BYTES} byte limit` }], isError: true };
    }
    fs.writeFileSync(safeFile, updated, "utf-8");
    return { content: [{ type: "text", text: `Updated ${relPath}` }], isError: false };
  }

  if (name === "verify_app_startup") {
    const files = await downloadWorkspaceFiles(projectId);
    if (files.length === 0) {
      return {
        content: [{ type: "text", text: "No files generated yet for this project." }],
        isError: true
      };
    }

    writeFilesSafely(files);

    const mainFile = files.find(f => f.name === "main.py" || f.name === "main.js" || f.name === "index.js" || f.name === "app/main.py" || f.name === "app/main.js");
    if (!mainFile) {
      return {
        content: [{ type: "text", text: "No main entrypoint file discovered to verify startup." }],
        isError: true
      };
    }

    const hasUv = await detectUv();

    const startupResult = await verifyApplicationStartup(sandboxDir, mainFile.name, hasUv);
    if (!startupResult.success) {
      return {
        content: [{
          type: "text",
          text: `Startup check FAILED.\nLogs:\n${startupResult.logs.join("\n")}\nError:\n${startupResult.errorMsg}`
        }],
        isError: true
      };
    }

    return {
      content: [{ type: "text", text: `Startup check PASSED. Logs:\n${startupResult.logs.join("\n")}` }],
      isError: false
    };
  }

  if (name === "run_qa_tests") {
    const files = await downloadWorkspaceFiles(projectId);
    if (files.length === 0) {
      return {
        content: [{ type: "text", text: "No files generated yet for this project." }],
        isError: true
      };
    }

    writeFilesSafely(files);

    // Check startup first
    const mainFile = files.find(f => f.name === "main.py" || f.name === "main.js" || f.name === "index.js" || f.name === "app/main.py" || f.name === "app/main.js");
    const hasUv = await detectUv();

    if (mainFile) {
      const startupResult = await verifyApplicationStartup(sandboxDir, mainFile.name, hasUv);
      if (!startupResult.success) {
        await sendReport(projectId, false, startupResult.logs, [startupResult.errorMsg]);
        return {
          content: [{
            type: "text",
            text: `QA Execution failed at startup phase.\nLogs:\n${startupResult.logs.join("\n")}\nError:\n${startupResult.errorMsg}`
          }],
          isError: true
        };
      }
    }

    // Locate test file
    const testFile = files.find(f => f.name.startsWith("test."));
    if (!testFile) {
      await sendReport(projectId, true, ["No test scripts found. Scaffolding marked successful."], []);
      return {
        content: [{ type: "text", text: "No test script file found. Marked success by default." }],
        isError: false
      };
    }

    const testFilePath = resolveSafePath(sandboxDir, testFile.name);
    if (!testFilePath) {
      throw new Error(`Rejected unsafe test file path: ${testFile.name}`);
    }

    const ext = testFile.name.endsWith(".js") ? "js" : "py";
    if (!isSubstantiveTestFile(testFile.content, testFile.name)) {
      const aiTestContent = await generateAIAssertions(files, testFile.name, ext, projectId);
      if (aiTestContent) {
        const safetyCheck = validateTestScriptSafety(aiTestContent);
        if (!safetyCheck.safe) {
          debugLog(`Rejected unsafe AI-generated test script: ${safetyCheck.reason}`);
        } else {
          fs.writeFileSync(testFilePath, aiTestContent);
        }
      }
    } else {
      debugLog(`Preserving substantive Developer-authored test suite: ${testFile.name}`);
    }

    let testBin = "";
    let testArgs: string[] = [];
    if (testFile.name.endsWith(".js")) {
      testBin = "node";
      testArgs = [testFilePath];
    } else {
      if (hasUv) {
        const hasReq = fs.existsSync(path.join(sandboxDir, "requirements.txt"));
        testBin = "uv";
        testArgs = hasReq
          ? ["run", "--no-project", "--with-requirements", "requirements.txt", "python", testFilePath]
          : ["run", "--no-project", "python", testFilePath];
      } else {
        testBin = await detectPythonBinary();
        testArgs = [testFilePath];
      }
    }

    const commandDisplay = `${testBin} ${testArgs.join(" ")}`;

    return new Promise((resolve) => {
      execFile(testBin, testArgs, {
        cwd: sandboxDir,
        timeout: 15000,
        maxBuffer: 10 * 1024 * 1024,
        env: buildSafeSandboxEnv(sandboxDir)
      }, async (error, stdout, stderr) => {
        const logs = stdout.split("\n").filter(Boolean);
        const errors = stderr.split("\n").filter(Boolean);

        // Save local logs safely
        try {
          const genRoot = path.resolve(__dirname, "../../../generated");
          const genLogDir = resolveSafePath(genRoot, projectId);
          if (genLogDir && fs.existsSync(genLogDir)) {
            const logContent = `========================================\n Valkyrie QA Runner Execution Log\n Project: ${projectId}\n Timestamp: ${new Date().toISOString()}\n Command: ${commandDisplay}\n Status: ${error ? "FAILED" : "PASSED"}\n========================================\n\n[STDOUT]\n${stdout}\n\n[STDERR]\n${stderr || (error ? error.message : "")}\n`;
            fs.writeFileSync(path.join(genLogDir, "qa_runner.log"), logContent, "utf-8");
          }
        } catch (e) {}

        if (error) {
          errors.push(error.message);
          await sendReport(projectId, false, logs, errors);
          resolve({
            content: [{
              type: "text",
              text: `QA execution FAILED.\nStdout:\n${stdout}\nStderr:\n${stderr || error.message}`
            }],
            isError: true
          });
        } else {
          await sendReport(projectId, true, logs, errors);
          resolve({
            content: [{
              type: "text",
              text: `QA execution PASSED.\nStdout:\n${stdout}`
            }],
            isError: false
          });
        }
      });
    });
  }

  throw new Error(`Tool not found: ${name}`);
}
