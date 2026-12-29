import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { IncomingMessage, ServerResponse } from 'http';
import { Socket } from 'net';
import { DynamicMockResponse, MAX_REQUEST_BODY_SIZE_BYTES, NodeTestServer } from '../main';
import { postRequest, wait } from './test-utils';

const host = 'http://localhost:8099';
const waitTimeInMs = 200;

describe('node-test-server hardening integration test', () => {
  let subject: NodeTestServer;

  beforeEach((): void => {
    subject = new NodeTestServer();
    subject.startServer({ port: 8099 });
  });

  afterEach(async (): Promise<void> => {
    await subject.stopServer();
    await wait(waitTimeInMs);
  });

  describe('malformed request bodies', () => {
    it('should respond 400 (and stay alive) when the body is not valid JSON', async () => {
      const response: Response = await fetch(`${host}/resources`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{ this is not valid json'
      });
      expect(response.status).toBe(400);

      // server must still be responsive after a malformed request
      const heartbeat = await fetch(`${host}/_/heartbeat`);
      expect(heartbeat.status).toBe(200);
    });

    it('should respond 413 (and stay alive) when the body exceeds the configured size limit', async () => {
      const response: Response = await fetch(`${host}/resources`, {
        method: 'POST',
        body: Buffer.alloc(MAX_REQUEST_BODY_SIZE_BYTES + 1)
      });
      expect(response.status).toBe(413);

      const heartbeat = await fetch(`${host}/_/heartbeat`);
      expect(heartbeat.status).toBe(200);
    }, 30000);
  });

  describe('failing dynamic mock responses', (): void => {
    let consoleErrorSpy: jest.SpiedFunction<typeof console.error>;

    function prepareMockResponse(mockResponse: DynamicMockResponse): void {
      subject['mockResponses'] = {
        '/resources': {
          'GET': {
            mode: 'REPEAT',
            nextResponseIndex: 0,
            mockResponses: [mockResponse]
          }
        }
      };
    }

    beforeEach((): void => {
      consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation((): void => undefined);
      prepareMockResponse((): void => {
        throw new Error('mock response failed');
      });
    });

    afterEach((): void => {
      consoleErrorSpy.mockRestore();
    });

    it('responds with 500 to a mock response that throws before it writes the head', async (): Promise<void> => {
      const response: Response = await fetch(`${host}/resources`);

      expect(response.status).toBe(500);
      expect(response.statusText).toBe('Internal Server Error');
      expect(await response.text()).toBe('');
    });

    it('responds with 500 to a mock response that rejects before it writes the head', async (): Promise<void> => {
      prepareMockResponse((): Promise<void> => Promise.reject(new Error('mock response failed')));

      const response: Response = await fetch(`${host}/resources`);

      expect(response.status).toBe(500);
      expect(response.statusText).toBe('Internal Server Error');
      expect(await response.text()).toBe('');
    });

    it('drops the status message and the headers that were set before the failure', async (): Promise<void> => {
      prepareMockResponse((_req: IncomingMessage, res: ServerResponse): void => {
        res.statusMessage = 'Created';
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Content-Length', 13);
        throw new Error('mock response failed');
      });

      const response: Response = await fetch(`${host}/resources`);

      expect(response.status).toBe(500);
      expect(response.statusText).toBe('Internal Server Error');
      expect(response.headers.get('Content-Type')).toBeNull();
      expect(await response.text()).toBe('');
    });

    it('closes the connection if the failure happens after the head was written', async (): Promise<void> => {
      prepareMockResponse((_req: IncomingMessage, res: ServerResponse): void => {
        res.writeHead(200);
        throw new Error('mock response failed');
      });

      await expect(fetch(`${host}/resources`)).rejects.toMatchObject({
        cause: {
          code: 'UND_ERR_SOCKET'
        }
      });
    });

    it('closes the connection if the failure happens after a part of the body was sent', async (): Promise<void> => {
      prepareMockResponse(async (_req: IncomingMessage, res: ServerResponse): Promise<void> => {
        res.writeHead(200);
        await new Promise<void>((resolve: () => void): void => {
          res.write('partial', (): void => resolve());
        });
        throw new Error('mock response failed');
      });

      const response: Response = await fetch(`${host}/resources`);

      expect(response.status).toBe(200);
      await expect(response.text()).rejects.toMatchObject({
        cause: {
          code: 'UND_ERR_SOCKET'
        }
      });
    });

    it('completes the response and keeps the connection open if the failure happens after the end', async (): Promise<void> => {
      let socket: Socket | undefined;
      prepareMockResponse((req: IncomingMessage, res: ServerResponse): void => {
        socket = req.socket;
        res.writeHead(200);
        res.end('complete');
        throw new Error('mock response failed');
      });

      const response: Response = await fetch(`${host}/resources`);

      expect(response.status).toBe(200);
      expect(await response.text()).toBe('complete');
      expect(socket).toBeDefined();
      expect(socket?.destroyed).toBe(false);
    });
  });

  describe('POST /_/mock-responses validation', () => {
    it('should respond 400 and not register anything when the request body is invalid', async () => {
      const response: Response = await postRequest(`${host}/_/mock-responses`, {
        body: {
          mockRequest: { path: '/resources' }, // missing method
          mockResponses: [{ status: 200 }],
          mode: 'REPEAT'
        }
      });
      expect(response.status).toBe(400);
      expect(subject['mockResponses']).toEqual({});
    });
  });

  describe('POST /_/stop in library mode', () => {
    let exitSpy: jest.SpiedFunction<typeof process.exit>;

    beforeEach(() => {
      exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    });

    afterEach(() => {
      exitSpy.mockRestore();
    });

    it('should stop the server without exiting the current (host) process', async () => {
      const response: Response = await postRequest(`${host}/_/stop`);
      expect(response.status).toBe(202);
      await wait(waitTimeInMs);

      expect(exitSpy).not.toHaveBeenCalled();
      // the underlying HTTP server is really gone now
      await expect(fetch(`${host}/_/heartbeat`)).rejects.toThrow();
    });
  });
});
