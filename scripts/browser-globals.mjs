import { Buffer } from "buffer";
const process = {
  browser: true, env: {}, versions: { node: "18.0.0" }, argv: [],
  stdin: { fd: 0 }, stdout: { fd: 1, write() {} }, stderr: { fd: 2, write() {} },
  cwd: () => "/workspace", platform: "browser"
};
export { process, Buffer };
