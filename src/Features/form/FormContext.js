import { createContext } from 'react';

/** @description Initial model provided by the extension host. */
export const BootstrapContext = createContext(null);

/** @description Controlled values and named form actions shared by sections. */
export const FormContext = createContext(null);
