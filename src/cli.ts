#!/usr/bin/env node

import { install, uninstall } from "./install.js";
import { startServer } from "./server.js";

const VERSION = "0.1.0";

function showHelp(): void {
  console.log(`
quick-media-mcp v${VERSION}

Unified MCP server for Quick Screenshot & Quick Video Chrome extensions.
Allows Claude Code to capture screenshots and record videos via MCP protocol.

Usage:
  quick-media-mcp              Start the MCP server (used by Claude Code)
  quick-media-mcp --install    Configure Claude Code to use this server
  quick-media-mcp --uninstall  Remove configuration from Claude Code
  quick-media-mcp --help       Show this help
  quick-media-mcp --version    Show version

Installation:
  npm install -g quick-media-mcp
  quick-media-mcp --install

Then restart Claude Code and enable "MCP Mode" in the extension(s).

Tools:
  Screenshot:
    - screenshot:capture    Capture a screenshot
    - screenshot:status     Check Quick Screenshot connection

  Video:
    - video:start          Start recording
    - video:stop           Stop recording and save
    - video:status         Check Quick Video connection
`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0];

  switch (command) {
    case "--help":
    case "-h":
      showHelp();
      break;

    case "--version":
    case "-v":
      console.log(VERSION);
      break;

    case "--install":
      install();
      break;

    case "--uninstall":
      uninstall();
      break;

    default:
      await startServer(VERSION);
      break;
  }
}

main().catch(console.error);
