import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { withLiveBudget } from './live-budget';

describe('live call budget', () => {
  it('reserves before dispatch and prevents spending above the approved total', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'budget-'));
    let calls = 0;
    const call = async () => {
      const ledger = JSON.parse(await readFile(path.join(directory, 'budget.json'), 'utf8'));
      expect(ledger.reservedMicroUsd).toBe(100000);
      expect(ledger.calls[0].state).toBe('reserved');
      calls++;
      return { usage: { inputTokens: { total: 100 }, outputTokens: { total: 20 } } };
    };
    try {
      await withLiveBudget(directory, 0.15, call);
      await expect(withLiveBudget(directory, 0.15, call)).rejects.toThrow('live-budget-exhausted');
      expect(calls).toBe(1);
    } finally {
      await rm(directory, { recursive: true });
    }
  });
  it('retains uncertain reservations and refuses another call', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'budget-'));
    try {
      await expect(
        withLiveBudget(directory, 5, async () => {
          throw new Error('remote failure with private body');
        })
      ).rejects.toThrow('paid-outcome-needs-review');
      let called = false;
      await expect(
        withLiveBudget(directory, 5, async () => {
          called = true;
          return { usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } };
        })
      ).rejects.toThrow('unsettled-paid-outcome');
      expect(called).toBe(false);
    } finally {
      await rm(directory, { recursive: true });
    }
  });
  it('enforces the approved call count even when the monetary allowance remains', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'budget-'));
    let calls = 0;
    const call = async () => {
      calls++;
      return { usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } };
    };
    try {
      await withLiveBudget(directory, 5, call, 2);
      await withLiveBudget(directory, 5, call, 2);
      await expect(withLiveBudget(directory, 5, call, 2)).rejects.toThrow('live-workload-exhausted');
      expect(calls).toBe(2);
      const ledger = JSON.parse(await readFile(path.join(directory, 'budget.json'), 'utf8'));
      expect(ledger.calls).toHaveLength(2);
      expect(ledger.reservedMicroUsd).toBe(200000);
    } finally {
      await rm(directory, { recursive: true });
    }
  });
  it('does not dispatch a concurrent call while the budget lock is held', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'budget-'));
    let release: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started: (() => void) | undefined;
    const dispatch = new Promise<void>((resolve) => {
      started = resolve;
    });
    let secondCalled = false;
    const first = withLiveBudget(
      directory,
      5,
      async () => {
        started!();
        await pending;
        return { usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } };
      },
      1
    );
    try {
      await dispatch;
      await expect(
        withLiveBudget(
          directory,
          5,
          async () => {
            secondCalled = true;
            return { usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } };
          },
          1
        )
      ).rejects.toThrow();
      expect(secondCalled).toBe(false);
    } finally {
      release!();
      await first;
      await rm(directory, { recursive: true });
    }
  });
});
