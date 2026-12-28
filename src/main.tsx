import React from 'react'
import ReactDOM from 'react-dom/client'
import { Capacitor } from '@capacitor/core'
import App from './App'
import '@fontsource-variable/plus-jakarta-sans'
import '@fontsource-variable/unbounded'
import './style.css'
import './export.css'
import './editor.css'
import './mobile.css'
import './pro.css'
import './glass.css'
import './premium.css'

ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>)

if ('serviceWorker' in navigator && import.meta.env.PROD && !Capacitor.isNativePlatform()) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => undefined))
}
