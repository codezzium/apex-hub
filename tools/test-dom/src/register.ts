import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "https://hub.test/" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
