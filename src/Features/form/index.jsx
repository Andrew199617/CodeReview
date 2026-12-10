import { createRoot } from 'react-dom/client';
import { BootstrapContext } from '#SRC/Features/form/FormContext.js';
import { FeatureForm } from '#SRC/Features/form/FeatureForm.jsx';
import './FeatureForm.css';

/** @description Safely serialized model embedded by the extension. */
const bootstrap = JSON.parse(document.getElementById('initial-model').textContent);

/** @description React owns the feature form DOM for the webview lifetime. */
const root = createRoot(document.getElementById('feature-form'));
root.render(<BootstrapContext.Provider value={bootstrap}><FeatureForm /></BootstrapContext.Provider>);
