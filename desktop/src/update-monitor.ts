// Elapsed time is only a prompt to check the updater window. It cannot tell us
// whether the download, verification or shutdown step has failed.
export function watchUpdate(
  running: () => boolean,
  onWait: () => void,
  onExit: () => void,
) {
  const started = Date.now();
  let reminded = false;
  const timer = setInterval(() => {
    if (!running()) {
      clearInterval(timer);
      onExit();
    } else if (!reminded && Date.now() - started >= 180_000) {
      reminded = true;
      onWait();
    }
  }, 1000);
  return () => clearInterval(timer);
}
