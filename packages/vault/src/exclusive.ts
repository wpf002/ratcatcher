/**
 * Runs timed jobs one at a time. Pack times and gzip/zstd baseline times are compared against each
 * other, so a job measured while another one holds the CPU would make its side of the score wrong.
 */
export function createExclusive(): <T>(job: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(job: () => Promise<T>) => {
    const run = tail.then(job, job);
    tail = run.catch(() => undefined);
    return run;
  };
}
