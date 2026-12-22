import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import './index.css'
import { TRPCProvider } from "@/providers/trpc"
import App from './App.tsx'
import { Toaster } from '@/components/ThemedToaster'
import { PasswordGate } from '@/components/PasswordGate'
import { installStaleChunkGuard } from '@/lib/stale-chunk'
import { toast } from 'sonner'
import { fmtQty, installMkNumbers } from '@/lib/format'
import { installDecimalComma } from '@/lib/decimal-input'

installStaleChunkGuard()
installMkNumbers()
installDecimalComma((typed, thousands) =>
  toast.info(`${typed} е прочитано како ${fmtQty(typed)}. Ако мислевте ${thousands}, напишете го без точка.`))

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
