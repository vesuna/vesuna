import { DurableObject } from 'cloudflare:workers';
import { storageDriver } from '../../src/cloudflare/storage.ts';
import { applyMigrations, createDb } from '../../src/ledger/db.ts';
import { conformance } from '../engine/conformance.ts';

interface Env {
  ENGINE: DurableNamespace;
}

/** Runs the engine checks inside a Durable Object, on the same storage driver the deployed service uses. */
export class Engine extends DurableObject<Env> {
  async fetch(): Promise<Response> {
    const driver = storageDriver(this.ctx.storage);
    applyMigrations(driver);
    return Response.json(await conformance(createDb(driver)));
  }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return env.ENGINE.getByName('conformance').fetch(request);
  },
};
