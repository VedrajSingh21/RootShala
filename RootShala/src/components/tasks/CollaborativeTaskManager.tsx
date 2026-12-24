import React, { useState } from 'react';
import type { CollaborativeTask, Role } from '../../types';

interface CollaborativeTaskManagerProps {
  tasks: CollaborativeTask[];
  currentRole: Role;
  onAddTask: (task: CollaborativeTask) => void;
  onUpdateTaskStatus: (taskId: string, status: CollaborativeTask['status']) => void;
}

const assignableRoles: Role[] = ['Principal', 'Class Teacher', 'Accountant', 'Receptionist', 'IT Support'];
const statuses: CollaborativeTask['status'][] = ['BACKLOG', 'IN_PROGRESS', 'UNDER_REVIEW', 'COMPLETED'];

export const CollaborativeTaskManager: React.FC<CollaborativeTaskManagerProps> = ({ tasks, currentRole, onAddTask, onUpdateTaskStatus }) => {
  const [title, setTitle] = useState('');
  const [role, setRole] = useState<Role>('Principal');
  const [priority, setPriority] = useState<CollaborativeTask['priority']>('MEDIUM');
  const mayManage = currentRole === 'Principal' || currentRole === 'Super Admin';

  const createTask = (event: React.FormEvent) => {
    event.preventDefault();
    const value = title.trim();
    if (!mayManage || !value || value.length > 120) return;
    onAddTask({
      id: 'TSK-' + crypto.randomUUID(), title: value, assignedRole: role,
      assignedTo: role + ' Team', priority, dueDate: new Date().toISOString().slice(0, 10),
      status: 'BACKLOG', module: 'Operations', aiSuggested: false
    });
    setTitle('');
  };

  return (
    <section className="space-y-5">
      <header>
        <h1 className="text-2xl font-bold text-slate-900">School task board</h1>
        <p className="text-sm text-slate-600">Manage the tasks available to your verified role. Google Tasks synchronization is not available in this demo; no external task or contact data is loaded.</p>
      </header>
      {mayManage && <form onSubmit={createTask} className="grid gap-3 p-4 rounded-xl border border-slate-200 bg-white lg:grid-cols-4">
        <label className="text-sm font-semibold">Task title
          <input className="mt-1 w-full rounded-lg border p-2" value={title} onChange={event => setTitle(event.target.value)} required maxLength={120}/>
        </label>
        <label className="text-sm font-semibold">Assign role
          <select className="mt-1 w-full rounded-lg border p-2" value={role} onChange={event => setRole(event.target.value as Role)}>
            {assignableRoles.map(item => <option key={item}>{item}</option>)}
          </select>
        </label>
        <label className="text-sm font-semibold">Priority
          <select className="mt-1 w-full rounded-lg border p-2" value={priority} onChange={event => setPriority(event.target.value as CollaborativeTask['priority'])}>
            {['LOW','MEDIUM','HIGH'].map(item => <option key={item}>{item}</option>)}
          </select>
        </label>
        <button type="submit" className="self-end rounded-lg bg-emerald-700 text-white font-semibold p-2">Add local task</button>
      </form>}
      {tasks.length === 0 ? <p className="p-4 rounded-xl border border-slate-200 bg-white text-slate-600">No authorized task records available.</p> :
        <ul className="grid gap-3 md:grid-cols-2">
          {tasks.map(task => <li key={task.id} className="rounded-xl border border-slate-200 bg-white p-4">
            <h2 className="font-semibold text-slate-900">{task.title}</h2>
            <p className="text-sm text-slate-600">{task.assignedRole} · {task.priority} · {task.dueDate}</p>
            <label className="block mt-2 text-sm">Status
              <select disabled={!mayManage} className="ml-2 rounded border p-1" value={task.status} onChange={event => onUpdateTaskStatus(task.id, event.target.value as CollaborativeTask['status'])}>
                {statuses.map(status => <option key={status}>{status}</option>)}
              </select>
            </label>
          </li>)}
        </ul>}
    </section>
  );
};
