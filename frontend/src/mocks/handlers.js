import { http, HttpResponse, delay } from 'msw'
import { db, authUser, seedDatabase } from './db.js'

seedDatabase()

const json = (data, status = 200) => HttpResponse.json(data, { status })
let currentAuthUser = authUser
let isAuthenticated = false

function mockUserForEmail(email) {
  if (email === 'venue.staff@example.com') {
    return {
      ...authUser,
      name: 'Tunde Adeyemi',
      email,
      roles: [{ id: 2, name: 'venue_staff' }],
    }
  }

  if (email === 'organizer@example.com') {
    return {
      ...authUser,
      name: 'Amina Yusuf',
      email,
      roles: [{ id: 3, name: 'organizer' }],
    }
  }

  return { ...authUser, email }
}

/**
 * Routes are registered with a leading `*` wildcard so they match whichever
 * origin axios resolves against — see the note above `handlers`.
 */

async function eventList({ request }) {
  await delay(120)
  const url = new URL(request.url)
  const search = url.searchParams.get('search') ?? url.searchParams.get('q') ?? ''
  const category = url.searchParams.get('category') ?? ''
  const filter = url.searchParams.get('filter') ?? ''
  const sort = url.searchParams.get('sort') ?? ''
  const limit = Number(url.searchParams.get('limit') ?? '50')

  let list = db.event.getAll()
  if (category) list = list.filter((e) => e.category.toLowerCase() === category.toLowerCase())
  if (search) {
    const q = search.toLowerCase()
    list = list.filter(
      (e) =>
        e.title.toLowerCase().includes(q) ||
        e.description.toLowerCase().includes(q) ||
        e.venue_name.toLowerCase().includes(q) ||
        e.category.toLowerCase().includes(q),
    )
  }

  // Same calendar windows as Event::scopeWithinWindow.
  const now = Date.now()
  if (filter === 'today') list = list.filter((e) => new Date(e.start_datetime).getTime() <= now + 86400000)
  else if (filter === 'week') list = list.filter((e) => new Date(e.start_datetime).getTime() <= now + 7 * 86400000)
  else if (filter === 'month') list = list.filter((e) => new Date(e.start_datetime).getTime() <= now + 31 * 86400000)

  if (sort || filter === 'popular') {
    list.sort((a, b) => new Date(a.start_datetime) - new Date(b.start_datetime))
  }
  return json({ data: list.slice(0, limit) })
}

async function listCategories() {
  await delay(80)
  return json({ data: db.category.getAll().map((c) => c.name) })
}

async function showOrder({ params }) {
  await delay(200)
  const order = db.order.findFirst({ where: { id: { equals: String(params.orderId) } } })
  if (!order) return json({ message: 'Order not found' }, 404)
  return json({ data: order })
}

async function listTickets() {
  await delay(120)
  return json({ data: db.ticket.getAll() })
}

export const handlers = [
  // Every route uses a leading `*` so the pattern matches whichever origin
  // axios resolves against (Vite dev server, backend base URL, or the
  // http://mock.local origin used by npm run check:mocks). `*/events`
  // consequently covers BOTH /events and /api/events spellings.
  //
  /* ------------------------------- events ------------------------------- */
  http.get('*/events', eventList),
  http.get('*/events/:eventId', async ({ params }) => {
    await delay(100)
    const event = db.event.findFirst({ where: { id: { equals: Number(params.eventId) } } })
    if (!event) return json({ message: 'Event not found.' }, 404)
    return json({ data: event })
  }),

  /* ------------------------------ categories ---------------------------- */
  http.get('*/categories', listCategories),

  /* -------------------------------- auth -------------------------------- */
  http.get('*/sanctum/csrf-cookie', async () => new HttpResponse(null, { status: 204 })),
  http.post('*/auth/login', async ({ request }) => {
    const body = await request.json()
    await delay(250)
    if (!body?.email || !body?.password) return json({ message: 'Invalid credentials.' }, 401)
    currentAuthUser = mockUserForEmail(body.email)
    isAuthenticated = true
    return json({
      data: { user: currentAuthUser, token: 'mock-session-token' },
    })
  }),
  http.get('*/auth/me', async () => {
    if (!isAuthenticated) return json({ message: 'Unauthenticated.' }, 401)
    return json(currentAuthUser)
  }),
  http.post('*/auth/logout', async () => {
    currentAuthUser = authUser
    isAuthenticated = false
    return json({ data: { success: true } })
  }),
  http.post('*/auth/register', async ({ request }) => {
    const body = await request.json()
    await delay(250)
    if (!body?.name || String(body.name).trim().length < 2) {
      return json(
        { message: 'The name field must be at least 2 characters.', errors: { name: ['The name field must be at least 2 characters.'] } },
        422,
      )
    }
    if (!body?.email || !/^\S+@\S+\.\S+$/.test(body.email)) {
      return json(
        { message: 'The email field must be a valid email address.', errors: { email: ['The email field must be a valid email address.'] } },
        422,
      )
    }
    if (!body?.password || String(body.password).length < 8) {
      return json(
        { message: 'The password field must be at least 8 characters.', errors: { password: ['The password field must be at least 8 characters.'] } },
        422,
      )
    }
    // Generic success (same whether email existed or was created) to avoid enumeration
    return json({ message: 'If this email is not already registered, an account has been created. Please check your email to continue.' })
  }),
  http.post('*/auth/forgot-password', async () => {
    await delay(150)
    return json({ message: 'If an account exists, a reset link has been sent' })
  }),
  http.post('*/auth/reset-password', async ({ request }) => {
    const body = await request.json()
    await delay(200)
    if (!body?.token) return json({ message: 'This link has expired or is invalid' }, 400)
    // Backend contract: token + newPassword (min 8), no confirmation field.
    if (!body?.newPassword || String(body.newPassword).length < 8) {
      return json(
        { message: 'The new password field must be at least 8 characters.', errors: { newPassword: ['The new password field must be at least 8 characters.'] } },
        422,
      )
    }
    return json({ message: 'Password reset successfully' })
  }),
  // Own organizer profile (bigint id), resolved from the bearer token —
  // must precede the public /organizers/:id pattern below.
  http.get('*/organizers/me', async () => {
    const isOrganizer = (currentAuthUser.roles || []).some((r) => r.name === 'organizer')
    if (!isAuthenticated || !isOrganizer) {
      return json({ message: 'Forbidden — organizer role required' }, 403)
    }
    return json({
      data: { id: 1, displayName: currentAuthUser.name, totalEventsCreated: 0, totalTicketsSold: 0 },
    })
  }),
  http.get('*/organizers/:organizerId', async () => json({ data: null })),

  /* ------------------------------ check-in ------------------------------ */
  http.get('*/venue/check-ins/stats', async () => {
    await delay(100)
    return json({ data: { total: 150, checked_in: 35, remaining: 115, rate: 23.3 } })
  }),
  http.get('*/venue/check-ins/search', async ({ request }) => {
    await delay(100)
    const query = new URL(request.url).searchParams.get('q')?.toLowerCase() ?? ''
    const attendees = [
      { id: 'check-in-1', name: 'Amaka Obi', email: 'amaka@example.com', ticket_code: 'EI-TCK-1001', checked_in: true },
      { id: 'check-in-2', name: 'Tunde Adeyemi', email: 'tunde@example.com', ticket_code: 'EI-TCK-1002', checked_in: false },
    ];
    const results = attendees.filter((attendee) =>
      [attendee.name, attendee.email, attendee.ticket_code].some((value) => value.toLowerCase().includes(query))
    )
    return json({ results, total: results.length, query })
  }),
  http.get('*/venue/check-ins/history', async () => {
    await delay(100)
    return json({ data: [] })
  }),
  http.get('*/venue/check-ins/export', async () => {
    await delay(100)
    return new HttpResponse('ticket_code,attendee_name,status\nEI-TCK-1001,Amaka Obi,checked_in\n', {
      headers: { 'Content-Type': 'text/csv' },
    })
  }),

  /* ------------------------------ newsletter ---------------------------- */
  http.post('*/newsletter/subscribe', async ({ request }) => {
    const body = await request.json()
    await delay(150)
    if (!body?.email || !/^\S+@\S+\.\S+$/.test(body.email)) {
      return json(
        { error: 'A valid email address is required.', message: 'A valid email address is required.' },
        422,
      )
    }
    return json({ message: 'Subscribed successfully.' }, 201)
  }),

  /* --------------------------- cart / checkout -------------------------- */
  // Mirrors CartController::verify: {valid, items:[{ticket_tier_id,
  // quantity, unit_price, line_total}], total, currency}.
  http.post('*/cart/verify', async ({ request }) => {
    const body = await request.json().catch(() => ({}))
    const items = (body?.items || []).map((item) => ({
      ticket_tier_id: item.ticket_tier_id,
      event_id: item.event_id ?? null,
      valid: true,
      quantity: item.quantity || 1,
      unit_price: 5000,
      line_total: 5000 * (item.quantity || 1),
    }))
    return json({
      valid: true,
      items,
      total: items.reduce((sum, i) => sum + i.line_total, 0),
      currency: 'NGN',
    })
  }),
  http.post('*/checkout/create-payment-intent', async () => {
    await delay(300)
    const order = db.order.getAll()[0]
    return json({
      data: {
        orderId: order?.id ?? null,
        clientSecret: 'mock_client_secret',
        amount: Number(order?.totalPrice ?? '0'),
      },
    })
  }),

  /* -------------------------------- orders ------------------------------ */
  // UUID-keyed like Features\Checkout\Models\Order.
  http.get('*/orders/:orderId', showOrder),

  /* ----------------------------- my tickets ----------------------------- */
  http.get('*/my-tickets', listTickets),
  http.get('*/tickets', listTickets),
]
