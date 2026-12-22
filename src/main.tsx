import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import './index.css'
import { TRPCProvider } from "@/providers/trpc"
import App from './App.tsx'
import { Toaster } from '@/components/ThemedToaster'
import { PasswordGate } from '@/components/PasswordGate'
import { installStaleChunkGuard } from '@/lib/stale-chunk'

installStaleChunkGuard()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <TRPCProvider>
        <PasswordGate>
        <App />
        </PasswordGate>
        <Toaster />
      </TRPCProvider>
    </BrowserRouter>
  </StrictMode>,
)
