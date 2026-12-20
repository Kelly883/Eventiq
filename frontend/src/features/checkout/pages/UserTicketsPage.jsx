/**
 * The real attendee tickets page is MyTicketsLayout (features/tickets),
 * routed at /my-tickets. Re-export it here so the checkout feature
 * barrel never serves a placeholder page.
 */
export { default } from '../../tickets/components/MyTicketsLayout';
