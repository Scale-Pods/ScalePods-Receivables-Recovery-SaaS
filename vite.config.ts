import path from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import { createInvoiceWorkflowHandler } from './server/invoiceWorkflow.js'
import planLimitsHandler from './api/plan-limits.js'
import aiChatHandler from './api/ai-chat.js'
import aiCredentialsHandler from './api/ai-credentials.js'
import callCredentialsHandler from './api/call-credentials.js'
import callPromptsHandler from './api/call-prompts.js'
import aiModelsHandler from './api/ai-models.js'
import dialnexaVoicesHandler from './api/dialnexa-voices.js'
import dialnexaPhoneNumbersHandler from './api/dialnexa-phone-numbers.js'
import dialnexaAgentsHandler from './api/dialnexa-agents.js'
import dialnexaTestCallHandler from './api/dialnexa-test-call.js'
import dialnexaCallHandler from './api/dialnexa-call.js'
import voiceWebhookHandler from './api/voice-webhook.js'
import chatImageHandler from './api/chat-image.js'
import customerPortalHandler from './api/customer-portal.js'
import exchangeRatesHandler from './api/exchange-rates.js'
import authLoginHandler from './api/auth-login.js'
import authProfileHandler from './api/auth-profile.js'
import whatsappConfigHandler from './api/whatsapp-config.js'
import whatsappEmbeddedSignupHandler from './api/whatsapp-embedded-signup.js'
import whatsappIntegrationHandler from './api/whatsapp-integration.js'
import whatsappWebhookHandler from './api/whatsapp-webhook.js'
import whatsappTemplatesHandler from './api/whatsapp-templates.js'
import whatsappPaymentHandler from './api/whatsapp-payment.js'
import whatsappSendHandler from './api/whatsapp-send.js'

function googleTokenExchangePlugin(env: Record<string, string>): Plugin {
  return {
    name: 'google-token-exchange-dev-middleware',
    configureServer(server) {
      server.middlewares.use('/api/google-token-exchange', async (req, res) => {
        if (req.method === 'POST') {
          let body = ''
          req.on('data', (chunk) => {
            body += chunk
          })
          req.on('end', async () => {
            try {
              const { code, redirectUri, customerUid } = JSON.parse(body || '{}')
              const clientId = String(env.GOOGLE_CLIENT_ID || env.VITE_GOOGLE_CLIENT_ID || '').trim()
              const clientSecret = String(env.GOOGLE_CLIENT_SECRET || env.VITE_GOOGLE_CLIENT_SECRET || '').trim()

              if (!clientId || !clientSecret) {
                res.statusCode = 500
                res.setHeader('Content-Type', 'application/json')
                res.end(
                  JSON.stringify({
                    error: 'Missing VITE_GOOGLE_CLIENT_ID or VITE_GOOGLE_CLIENT_SECRET in .env',
                  })
                )
                return
              }

              // Exchange code with Google
              const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                  code,
                  client_id: clientId,
                  client_secret: clientSecret,
                  redirect_uri: redirectUri,
                  grant_type: 'authorization_code',
                }),
              })

              const tokenData: any = await tokenRes.json()

              if (!tokenRes.ok) {
                res.statusCode = tokenRes.status
                res.setHeader('Content-Type', 'application/json')
                res.end(
                  JSON.stringify({
                    error: tokenData.error_description || tokenData.error || 'Token exchange failed',
                  })
                )
                return
              }

              // Fetch Google user email
              const profileRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
                headers: { Authorization: `Bearer ${tokenData.access_token}` },
              })
              const profile: any = await profileRes.json()
              const email = profile.email || 'accounts@workspace'

              // Upsert to Supabase if configured
              const supabaseUrl = env.VITE_SUPABASE_URL || env.SUPABASE_URL
              const supabaseKey =
                env.SUPABASE_SERVICE_ROLE_KEY ||
                env.VITE_SUPABASE_ANON_KEY

              if (supabaseUrl && supabaseKey) {
                const { createClient } = await import('@supabase/supabase-js')
                const sb = createClient(supabaseUrl, supabaseKey)
                const rowPayload = {
                  customer_uid: customerUid || 'local_user',
                  provider: 'google',
                  connected_email: email,
                  refresh_token: tokenData.refresh_token || '',
                  is_active: true,
                  updated_at: new Date().toISOString(),
                }
                const attempt1 = await sb.from('user_email_integrations').upsert(rowPayload, { onConflict: 'customer_uid' })
                if (attempt1.error) {
                  const attempt2 = await sb.from('user_email_integrations').upsert(rowPayload, { onConflict: 'customer_uid,provider' })
                  if (attempt2.error) {
                    await sb.from('user_email_integrations').upsert(rowPayload)
                  }
                }

                // Sync connected_email to "Credentials" table
                if (customerUid && customerUid !== 'local_user') {
                  const numericId = Number(customerUid)
                  const idVal = !isNaN(numericId) && numericId > 0 && String(numericId) === String(customerUid) ? numericId : customerUid
                  const credAttempt1 = await sb.from('Credentials').update({ connected_email: email }).eq('uid', customerUid)
                  if (credAttempt1.error) {
                    const credAttempt2 = await sb.from('Credentials').update({ connected_email: email }).eq('id', idVal)
                    if (credAttempt2.error) {
                      await sb.from('Credentials').update({ connected_email: email }).eq('customer_uid', customerUid)
                    }
                  }
                }
              }

              res.statusCode = 200
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ success: true, email }))
            } catch (err: any) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: err.message || 'Internal error' }))
            }
          })
        } else {
          res.statusCode = 405
          res.end('Method not allowed')
        }
      })
    },
  }
}

function planLimitsPlugin(env: Record<string, string>): Plugin {
  return {
    name: 'plan-limits-dev-middleware',
    configureServer(server) {
      server.middlewares.use('/api/plan-limits', async (req, res) => {
        await planLimitsHandler(req, res, env)
      })
    },
  }
}

function aiChatPlugin(env: Record<string, string>): Plugin {
  return {
    name: 'ai-chat-dev-middleware',
    configureServer(server) {
      server.middlewares.use('/api/ai-chat', async (req, res) => {
        await aiChatHandler(req, res, env)
      })
    },
  }
}

function aiCredentialsPlugin(env: Record<string, string>): Plugin {
  return {
    name: 'ai-credentials-dev-middleware',
    configureServer(server) {
      server.middlewares.use('/api/ai-credentials', async (req, res) => {
        await aiCredentialsHandler(req, res, env)
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/ai-credentials', async (req, res) => {
        await aiCredentialsHandler(req, res, env)
      })
    },
  }
}

function callCredentialsPlugin(env: Record<string, string>): Plugin {
  return {
    name: 'call-credentials-dev-middleware',
    configureServer(server) {
      server.middlewares.use('/api/call-credentials', async (req, res) => {
        await callCredentialsHandler(req, res, env)
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/call-credentials', async (req, res) => {
        await callCredentialsHandler(req, res, env)
      })
    },
  }
}

function callPromptsPlugin(env: Record<string, string>): Plugin {
  return {
    name: 'call-prompts-dev-middleware',
    configureServer(server) {
      server.middlewares.use('/api/call-prompts', async (req, res) => {
        await callPromptsHandler(req, res, env)
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/call-prompts', async (req, res) => {
        await callPromptsHandler(req, res, env)
      })
    },
  }
}

function aiModelsPlugin(env: Record<string, string>): Plugin {
  return {
    name: 'ai-models-dev-middleware',
    configureServer(server) {
      server.middlewares.use('/api/ai-models', async (req, res) => {
        await aiModelsHandler(req, res, env)
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/ai-models', async (req, res) => {
        await aiModelsHandler(req, res, env)
      })
    },
  }
}

function dialnexaVoicesPlugin(env: Record<string, string>): Plugin {
  return {
    name: 'dialnexa-voices-dev-middleware',
    configureServer(server) {
      server.middlewares.use('/api/dialnexa-voices', async (req, res) => {
        await dialnexaVoicesHandler(req, res, env)
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/dialnexa-voices', async (req, res) => {
        await dialnexaVoicesHandler(req, res, env)
      })
    },
  }
}

function dialnexaPhoneNumbersPlugin(env: Record<string, string>): Plugin {
  return {
    name: 'dialnexa-phone-numbers-dev-middleware',
    configureServer(server) {
      server.middlewares.use('/api/dialnexa-phone-numbers', async (req, res) => {
        await dialnexaPhoneNumbersHandler(req, res, env)
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/dialnexa-phone-numbers', async (req, res) => {
        await dialnexaPhoneNumbersHandler(req, res, env)
      })
    },
  }
}

function dialnexaAgentsPlugin(env: Record<string, string>): Plugin {
  return {
    name: 'dialnexa-agents-dev-middleware',
    configureServer(server) {
      server.middlewares.use('/api/dialnexa-agents', async (req, res) => {
        await dialnexaAgentsHandler(req, res, env)
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/dialnexa-agents', async (req, res) => {
        await dialnexaAgentsHandler(req, res, env)
      })
    },
  }
}

function dialnexaTestCallPlugin(env: Record<string, string>): Plugin {
  return {
    name: 'dialnexa-test-call-dev-middleware',
    configureServer(server) {
      server.middlewares.use('/api/dialnexa-test-call', async (req, res) => {
        await dialnexaTestCallHandler(req, res, env)
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/dialnexa-test-call', async (req, res) => {
        await dialnexaTestCallHandler(req, res, env)
      })
    },
  }
}

function dialnexaCallPlugin(env: Record<string, string>): Plugin {
  return {
    name: 'dialnexa-call-dev-middleware',
    configureServer(server) {
      server.middlewares.use('/api/dialnexa-call', async (req, res) => {
        await dialnexaCallHandler(req, res, env)
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/dialnexa-call', async (req, res) => {
        await dialnexaCallHandler(req, res, env)
      })
    },
  }
}

function voiceWebhookPlugin(env: Record<string, string>): Plugin {
  return {
    name: 'voice-webhook-dev-middleware',
    configureServer(server) {
      server.middlewares.use('/api/voice/webhook', async (req, res) => {
        await voiceWebhookHandler(req, res, env)
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/voice/webhook', async (req, res) => {
        await voiceWebhookHandler(req, res, env)
      })
    },
  }
}

function chatImagePlugin(): Plugin {
  return {
    name: 'chat-image-dev-middleware',
    configureServer(server) {
      server.middlewares.use('/api/chat-image', async (req, res) => {
        await chatImageHandler(req, res)
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/chat-image', async (req, res) => {
        await chatImageHandler(req, res)
      })
    },
  }
}

function exchangeRatesPlugin(env: Record<string, string>): Plugin {
  return {
    name: 'exchange-rates-dev-middleware',
    configureServer(server) {
      server.middlewares.use('/api/exchange-rates', async (req, res) => {
        await exchangeRatesHandler(req, res, env)
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/exchange-rates', async (req, res) => {
        await exchangeRatesHandler(req, res, env)
      })
    },
  }
}

function authLoginPlugin(env: Record<string, string>): Plugin {
  return {
    name: 'auth-login-dev-middleware',
    configureServer(server) {
      server.middlewares.use('/api/auth-login', async (req, res) => {
        await authLoginHandler(req, res, env)
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/auth-login', async (req, res) => {
        await authLoginHandler(req, res, env)
      })
    },
  }
}

function authProfilePlugin(env: Record<string, string>): Plugin {
  return {
    name: 'auth-profile-dev-middleware',
    configureServer(server) {
      server.middlewares.use('/api/auth-profile', async (req, res) => {
        await authProfileHandler(req, res, env)
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/auth-profile', async (req, res) => {
        await authProfileHandler(req, res, env)
      })
    },
  }
}

function whatsappPlugin(env: Record<string, string>): Plugin {
  const routes: Record<string, (req: any, res: any, env: Record<string, string>) => Promise<void>> = {
    '/api/whatsapp-config': whatsappConfigHandler,
    '/api/whatsapp-embedded-signup': whatsappEmbeddedSignupHandler,
    '/api/whatsapp-integration': whatsappIntegrationHandler,
    '/api/whatsapp-webhook': whatsappWebhookHandler,
    '/api/whatsapp-templates': whatsappTemplatesHandler,
    '/api/whatsapp-payment': whatsappPaymentHandler,
    '/api/whatsapp-send': whatsappSendHandler,
  }

  const register = (server: { middlewares: { use: (path: string, fn: (req: any, res: any) => Promise<void>) => void } }) => {
    for (const [path, handler] of Object.entries(routes)) {
      server.middlewares.use(path, async (req, res) => {
        await handler(req, res, env)
      })
    }
  }

  return {
    name: 'whatsapp-dev-middleware',
    configureServer: register,
    configurePreviewServer: register,
  }
}

function invoiceWorkflowPlugin(env: Record<string, string>): Plugin {
  const routes: Record<string, ReturnType<typeof createInvoiceWorkflowHandler>> = {
    '/api/invoice-extract': createInvoiceWorkflowHandler('extract'),
    '/api/invoice-approve': createInvoiceWorkflowHandler('approve'),
    '/api/invoice-resolve-duplicate': createInvoiceWorkflowHandler('resolve-duplicate'),
    '/api/sequence-save': createInvoiceWorkflowHandler('sequence'),
  }

  return {
    name: 'invoice-workflow-dev-middleware',
    configureServer(server) {
      server.middlewares.use('/api/customer-portal', async (req, res) => {
        await customerPortalHandler(req, res, env)
      })
      for (const [path, handler] of Object.entries(routes)) {
        server.middlewares.use(path, async (req, res) => {
          await handler(req, res, env)
        })
      }
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/customer-portal', async (req, res) => {
        await customerPortalHandler(req, res, env)
      })
      for (const [path, handler] of Object.entries(routes)) {
        server.middlewares.use(path, async (req, res) => {
          await handler(req, res, env)
        })
      }
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')

  return {
    plugins: [react(), googleTokenExchangePlugin(env), planLimitsPlugin(env), aiChatPlugin(env), aiCredentialsPlugin(env), callCredentialsPlugin(env), callPromptsPlugin(env), aiModelsPlugin(env), dialnexaVoicesPlugin(env), dialnexaPhoneNumbersPlugin(env), dialnexaAgentsPlugin(env), dialnexaTestCallPlugin(env), dialnexaCallPlugin(env), voiceWebhookPlugin(env), chatImagePlugin(), exchangeRatesPlugin(env), authLoginPlugin(env), authProfilePlugin(env), whatsappPlugin(env), invoiceWorkflowPlugin(env)],
    resolve: {
      alias: [
        // Keep generated/copied UI primitives at the requested root-level /components/ui path.
        { find: /^@\/components(?:\/|$)/, replacement: `${path.resolve(process.cwd(), 'components')}/` },
        // Everything else follows the Vite + src convention used by the rest of the app.
        { find: /^@\//, replacement: `${path.resolve(process.cwd(), 'src')}/` },
      ],
    },
    envPrefix: ['VITE_'],
  }
})
