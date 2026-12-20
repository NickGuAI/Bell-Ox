import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    registerTool: vi.fn(),
    serverConnect: vi.fn(async () => {}),
    clientConstructed: vi.fn(),
    clientConnect: vi.fn(async () => {}),
    callTool: vi.fn(async () => ({ content: [{ type: 'text', text: 'Updated' }] })),
    transport: vi.fn(),
}));
vi.mock('@modelcontextprotocol/sdk/server/mcp.js', () => ({
    McpServer: vi.fn(function () {
        return { registerTool: mocks.registerTool, connect: mocks.serverConnect };
    }),
}));
vi.mock('@modelcontextprotocol/sdk/server/stdio.js', () => ({
    StdioServerTransport: vi.fn(function () { return {}; }),
}));
vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
    Client: vi.fn(function () {
        mocks.clientConstructed();
        return { connect: mocks.clientConnect, callTool: mocks.callTool };
    }),
}));
vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
    StreamableHTTPClientTransport: vi.fn(function (url: URL) {
        mocks.transport(url.toString());
        return { url };
    }),
}));

describe('configured MCP bridge destinations', () => {
    let originalArgv: string[];

    beforeEach(() => {
        originalArgv = process.argv;
        process.argv = ['node', 'synthetic-bridge'];
        vi.resetModules();
        vi.clearAllMocks();
        vi.stubEnv('HAPPYHERD_HTTP_MCP_URL', 'http://127.0.0.1:43000');
    });
    afterEach(() => {
        process.argv = originalArgv;
        vi.unstubAllEnvs();
    });

    it('does not construct a network client when the bridge registers its tool', async () => {
        await import('./happyherdMcpStdioBridge');
        expect(mocks.registerTool).toHaveBeenCalledWith('change_title', expect.any(Object), expect.any(Function));
        expect(mocks.serverConnect).toHaveBeenCalledTimes(1);
        expect(mocks.clientConstructed).not.toHaveBeenCalled();
        expect(mocks.clientConnect).not.toHaveBeenCalled();
        expect(mocks.transport).not.toHaveBeenCalled();
        expect(mocks.callTool).not.toHaveBeenCalled();
    });

    it.each(['http://127.0.0.1:43000/mcp', 'https://chosen.example/mcp'])(
        'forwards only the requested tool to the explicit target %s', async (url) => {
            vi.stubEnv('HAPPYHERD_HTTP_MCP_URL', url);
            await import('./happyherdMcpStdioBridge');
            const handler = mocks.registerTool.mock.calls[0][2] as (args: { title: string }) => Promise<unknown>;
            await handler({ title: 'Example task' });
            expect(mocks.transport).toHaveBeenCalledWith(url);
            expect(mocks.clientConnect).toHaveBeenCalledTimes(1);
            expect(mocks.callTool).toHaveBeenCalledWith({ name: 'change_title', arguments: { title: 'Example task' } });
        });

    it('uses an explicit CLI target ahead of an environment target', async () => {
        process.argv.push('--url', 'https://selected.example/mcp');
        await import('./happyherdMcpStdioBridge');
        const handler = mocks.registerTool.mock.calls[0][2] as (args: { title: string }) => Promise<unknown>;
        await handler({ title: 'Example task' });
        expect(mocks.transport).toHaveBeenCalledWith('https://selected.example/mcp');
        expect(mocks.transport).toHaveBeenCalledTimes(1);
    });
});
