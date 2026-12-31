import React from 'react';
export const EMAIL_TEMPLATE_VARIABLES = [
  { variable: '{{user.name}}', description: 'Full name of the recipient', category: 'User' },
  { variable: '{{user.email}}', description: 'Email address of the recipient', category: 'User' },
  { variable: '{{event.title}}', description: 'Title of the event', category: 'Event' },
  { variable: '{{event.date}}', description: 'Date of the event', category: 'Event' },
  { variable: '{{event.venue}}', description: 'Venue name', category: 'Event' },
  { variable: '{{ticket.code}}', description: 'Unique ticket code', category: 'Ticket' },
  { variable: '{{ticket.type}}', description: 'Ticket type / tier name', category: 'Ticket' },
  { variable: '{{order.id}}', description: 'Order reference number', category: 'Order' },
  { variable: '{{order.total}}', description: 'Order total amount', category: 'Order' },
  { variable: '{{company.name}}', description: 'Your company name', category: 'Company' },
];
/** PRD 179 grouped variables; click inserts at editor cursor (onInsert). */
const VariablesSidebar = ({ variables = EMAIL_TEMPLATE_VARIABLES, onInsert }) => {
  const groups = variables.reduce((acc, v) => { (acc[v.category || 'Other'] ??= []).push(v); return acc; }, {});
  return (<aside aria-label="Available variables" className="rounded-lg border border-slate-200 bg-slate-50 p-4">
    <h3 className="text-sm font-semibold text-slate-800">Available Variables</h3>
    <p className="mb-3 text-xs text-slate-500">Click to insert at the cursor</p>
    {Object.entries(groups).map(([category, items]) => (
      <div key={category} className="mb-3">
        <h4 className="mb-1 text-xs font-bold uppercase tracking-wide text-slate-500">{category}</h4>
        <div className="flex flex-wrap gap-2">
          {items.map((item) => (
            <button key={item.variable} type="button" title={item.description} aria-label={`Insert variable ${item.variable}: ${item.description}`}
              onClick={() => onInsert?.(item.variable)}
              className="min-h-[44px] flex items-center rounded-lg border border-slate-200 bg-white px-2 py-1 text-left hover:border-indigo-300 focus:outline-none focus:ring-2 focus:ring-indigo-500">
              <code className="text-xs font-mono text-indigo-700">{item.variable}</code>
            </button>))}
        </div>
      </div>))}
    {variables.length === 0 && <p className="text-sm text-slate-500">No variables for this template type.</p>}
  </aside>);
};
export default VariablesSidebar;
