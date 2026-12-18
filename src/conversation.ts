import {redact,type Change,type Correction} from './operational.js';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Store } from './domain.js';
import { vault } from './http/google.js';
import { intent, questionArea, type Area } from './http/workspace.js';

export const memoryChange = z.discriminatedUnion('action', [
  z.object({action: z.literal('preferences'), enabled:z.boolean(), style:z.enum(['normal','brief','detail'])}),
  z.object({action:z.literal('forget'), id:z.uuid()}),
  z.object({action:z.literal('clear')}),
]);
import type {Plan} from './combined.js';
type Turn = {combined?:Plan;id:string; at:number; question:string; answer:string; source:'google'|'notes'; channel:'web'|'telegram'};
type State = {corrections?:Correction[];enabled:boolean; style:'normal'|'brief'|'detail'; turns:Turn[]; revision:string; links:string};
export const isFollowUp = (text: string) =>
  /^(?:¿?y\b|¿?cu[aá]l|¿?qui[eé]n|¿?qu[eé] pasa|de es|resum[ií]|redact[aá]|prepar[aá]|respond[eé]|(?:el|la) (?:primer|segund|tercer)|ampli[aá]|explic[aá]|contame m[aá]s)/i.test(text.trim());
const empty = (): State => ({enabled:false,style:'normal',turns:[],revision:'',links:''});

// Serializa los cambios breves de ambas interfaces en la instancia de Silo.
// No se mantiene el bloqueo durante búsquedas ni llamadas a proveedores.
const pending = new Map<string,Promise<unknown>>();
async function serial<T>(key:string, task:()=>Promise<T>) {
  const next = (pending.get(key) ?? Promise.resolve()).then(task,task);
  pending.set(key,next);
  try { return await next; } finally { if (pending.get(key) === next) pending.delete(key); }
}

export function memory(store: Store, owner:string, area:Area) {
  const key = Buffer.from(process.env.GOOGLE_VAULT_KEY ?? '', 'base64');
  const available = key.length === 32 && /^google:v1:[a-f0-9]{64}$/.test(owner);
  const name = 'conversation:v1:' + owner + ':' + area;
  const box = vault<State>(key,name);
  async function load() {
    if (!available) return empty();
    const raw = await store.getSetting<string>(name);
    const state = raw ? box.open(raw) : empty();
    if (!raw) return state;
    const links = createHash('sha256').update(await store.getSetting<string>(owner) ?? '').digest('hex');
    if (state.links !== links) {
      state.turns = state.turns.filter(t=>t.source !== 'google');
      state.links = links;
      state.corrections=[];
    }
    return state;
  }
  const save = (state:State) => store.setSetting(name,box.seal(state));
  const view = ({enabled,style,turns}:State) => ({available,enabled,style,turns});
  return {
    available,
    async corrections() {
      const state=await load();
      return state.enabled ? state.corrections??[] : [];
    },
    async correct(change:Change){
      return serial(name,async()=>{
        const state=await load();
        if(!state.enabled || change.area!==area)return false;
        const rest=(state.corrections??[]).filter(x=>x.key!==change.key||x.scope!==change.scope);
        state.corrections='forget' in change?rest:[change,...rest].slice(0,200);
        await save(state);
        return true;
      });
    },
    async read() { return view(await load()); },
    async change(change:z.infer<typeof memoryChange>) {
      if (!available) throw new Error('Memoria no disponible');
      return serial(name,async()=>{
        const state = await load();
        if (change.action === 'preferences') {
          state.enabled = change.enabled;
          state.style = change.enabled ? change.style : 'normal';
          if (!change.enabled) state.turns = [];
        } else if (change.action === 'clear') state.turns = [];
        else state.turns = state.turns.filter(t=>t.id!==change.id);
        if(!state.enabled || change.action==="clear")state.corrections=[];
        state.revision = randomUUID();
        await save(state);
        return view(state);
      });
    },
    async start(question:string, channel:Turn['channel'], now:Date) {
      const state = await load();
      const last = state.turns[0];
      const recent = !/#privado\b/i.test(question) && state.enabled && last && now.getTime() >= last.at && now.getTime()-last.at<86400000 ? last : undefined;
      const follow = isFollowUp(question);
      const sameArea = !questionArea(question) || questionArea(question) === ((recent && questionArea(recent.question)) || area);
      const context = follow && sameArea ? recent : undefined;
      // Solo el tramo continuo del mismo origen y ámbito, nunca la respuesta de otro servicio.
      const chain: Turn[] = [];
      if (context) {
        for (const t of state.turns.slice(0, 4)) {
          if (t.combined || t.source !== context.source || now.getTime()-t.at >= 86400000) break;
          chain.unshift(t);
          if (!isFollowUp(t.question) || intent(t.question)) break;
        }
      }
      const anchor = chain.map(t=>t.question).join(' ').slice(0,500);
      const notes = context?.source==='notes' && !intent(question) ? anchor : '';
      const style = state.style==='brief' ? 'Respondé brevemente, en hasta tres puntos.' :
        state.style==='detail' ? 'Respondé con detalle y explicá las razones.' : '';
      return {
        style, enabled:state.enabled,
        combined:context?.combined && !intent(question) && !questionArea(context.question) ? context.combined : undefined,
        previous:!context?.combined && context?.source==='google' ? anchor : '',
        previousAnswer:!context?.combined && context?.source==='google' ? context.answer.slice(0,2000) : '',
        notesQuery:notes ? notes+' '+question : question,
        async remember(answer:string, source:Turn['source'], combined?:Plan) {
          if (!state.enabled || !answer.trim() || /#privado\b/i.test(question)) return;
          await serial(name,async()=>{
            const current = await load();
            if (!current.enabled || current.revision!==state.revision || current.links!==state.links) return;
            const turn:Turn = {...(combined?{combined:{...combined,topic:redact(combined.topic)}}:{}),id:randomUUID(),at:now.getTime(),channel,source,question:(combined?redact(question):question).slice(0,1000),
              answer:answer.length>6000 ? answer.slice(0,6000)+'… [respuesta recortada]' : answer};
            current.turns = [turn,...current.turns].sort((a,b)=>b.at-a.at).slice(0,20);
            await save(current);
          });
        },
      };
    },
  };
}
