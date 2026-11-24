import { createStart } from "@tanstack/react-start";

const startApplication = createStart(() => ({
  defaultSsr: false,
}));

export default startApplication;
