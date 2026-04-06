export type ConsumerTask = () => Promise<void>;

export function withInFlightGuard(task: ConsumerTask): ConsumerTask {
  let inFlight = false;

  return async () => {
    if (inFlight) {
      return;
    }

    inFlight = true;
    try {
      await task();
    } finally {
      inFlight = false;
    }
  };
}

export function runPollingConsumer(task: ConsumerTask, pollSeconds: number): () => void {
  const intervalMs = Math.max(2, pollSeconds) * 1000;
  void task();

  const timer = setInterval(() => {
    void task();
  }, intervalMs);
  timer.unref?.();

  return () => {
    clearInterval(timer);
  };
}
