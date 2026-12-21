// jsdom 31.3 wraps its dispatcher in undici's decompress interceptor, which Bun's built-in
// undici does not provide. The suites never fetch over the network, so a pass-through is enough.
import { interceptors } from "undici"

interceptors.decompress ??= () => (dispatch) => dispatch
