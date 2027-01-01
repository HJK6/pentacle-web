'use strict';
// The real page with two full threads of made-up data, one with its own chat and one from the record.
// Every read answers after a delay, `slow` makes single ones slower, and each painted frame is written down.
window.PentacleChatCore = {...require('../../pentacle-chat-core/src/services/workLanes.ts'), MAX_CHAT_ATTACHMENTS:5};
window.PentacleChatView = require('../../renderer/src/shared_transcript_view.ts');
const wire = require('../../pentacle-chat-core/tests/fixtures/thread-wire-v1.json');
const params = new URL(location.href).searchParams, delay = Number(params.get('delay') || 60);
const slow = window.slow = {}; // name of a read: times the usual delay, or 'refused'
const A = {stream_id:'fixture:a',generation:'generation-a'}, B = {stream_id:'fixture:b',generation:'generation-b'};
const sessions = [
  {stream_id:'fixture:assistant',title:'Fixture Assistant',assistant_display_name:'Fixture Assistant',visibility:'default',session_kind:'assistant_composite'},
  ...[A,B].map((v,i)=>({...v,session_generation:v.generation,title:i?'Record agent':'Chat agent',display_name:i?'Record agent':'Chat agent',visibility:'default',
    session_kind:'session',session_name:i?'b':'a',provider:'claude',model:'claude-fable-5',effort:'high',host:'local',status_card:{goal:'Review notes'}})) ];
const proof = window.proof = { reads:[], marks:[] };
const now = () => Math.round(performance.now()*10)/10;
const answer = (name, value) => {
  const row = { name, asked:now() }; proof.reads.push(row);
  return new Promise((resolve, reject) => setTimeout(() => { row.answered = now();
    if (slow[name] === 'refused') reject(Object.assign(Error('refused'),{code:'thread_unavailable'})); else resolve(typeof value === 'function' ? value() : value); }, delay*(Number(slow[name])||1)));
};
const stamp = n => new Date(Date.UTC(2026,11,20,3,n,0)).toISOString();
const words = n => 'Note '+n+'. '+['The earlier messages are still part of this discussion. Please keep the full decision alongside the draft.','The short answer is in the notes.',
  'We tried another view. That made it easier to compare the original reply with the later change and continue reading from the middle.','A third example completes the review.'][n%4];
const count = 30;
const items = Array.from({length:count},(_,i)=>({id:'native-'+(i+1),daemonSeq:i+1,kind:'ASSIST_TEXT',tone:'assistant',displayRule:'bubble:assistant',text:words(i+1),timestamp:stamp(2*i),isUser:false}));
const NATIVE = wire.show.thread_id, RECORD = 'thr-'+'b'.repeat(32);
const row = (kind,stream,id,n,text,author) => ({subject_kind:kind,entry_kind:kind,subject_stream:stream,subject_id:id,author,happened_at:stamp(n),written_at:stamp(n),
  opening_words:text.slice(0,40),text,detail:'',source_missing:false,full_text:true,pointer:kind==='direct_reply'?{event_id:Number(id)}:kind==='publication'?{publication_key:id}:{route_id:id}});
// Messages of the linked exchange with the assistant, two of them late in the chat.
const linked = [[3,'operator_message','Original idea: compare both drafts.'],[5,'publication','I passed this on to a new agent.'],[53,'operator_message','Can the second draft go out today?'],[55,'publication','The agent checks that now.']]
  .map(([n,kind,text]) => row(kind,'fixture:assistant','home-'+n,n,text,kind==='publication'?A.stream_id:'operator'));
const own = items.map((item,i)=>row('direct_reply',A.stream_id,String(item.daemonSeq),2*i,item.text,A.stream_id));
const record = Array.from({length:count},(_,i)=>row(i%4===1?'operator_message':'publication','thread:'+RECORD,'record-'+i,2*i,words(i+1),i%4===1?'operator':B.stream_id));
const newest = rows => rows.slice().sort((a,b)=>a.happened_at<b.happened_at?1:-1);
const timelines = {[NATIVE]:newest([...own,...linked]),[RECORD]:newest(record)};
const src = r => ({happened_at:r.happened_at,subject_id:r.subject_id,subject_kind:r.subject_kind,subject_stream:r.subject_stream});
const summaryFor = id => {
  const rows = id===NATIVE?own:record, saved_at = stamp(70), at = n => ({saved_at,source:src(rows[n])});
  const objective={sequence:1,...at(0),kind:'objective',text:'Send the second draft'};
  const d1={sequence:2,...at(25),kind:'decision',choice:'Use the shorter text',reason:'It is easier to read',active:true};
  const check={sequence:3,...at(27),kind:'check',check_id:'a',state:'met',text:'Both drafts compared'};
  const progress={sequence:4,saved_at,source:null,kind:'progress',result:'Compared',next:'Send it',owner:'Agent'};
  return {current:{objective,progress,checks:[check],decisions:[d1]},freshness:{objective_present:true,last_visible_save_at:saved_at,progress_at:saved_at,operator_messages_since_save:0},events:[progress,check,d1,objective],next_before:null};
};
const asked = {[NATIVE]:['q-one','q-two'],[RECORD]:['q-three']};
const notices = ['q-one','q-two','q-three'].map((id,i)=>({notification_id:'notice-'+id,producer:'agent_question.v1',state:'open',severity:'info',created_at:stamp(62+i),title:['Send it today?','Which title?','Keep the table?'][i],body:'Please choose.',
  actions:[{kind:'yes_no'}],question:{question_id:id,producer_stream_id:i===2?B.stream_id:A.stream_id,response_mode:'single_choice',options:[{label:'Yes',value:'yes'},{label:'No',value:'no'}],state:'open',allow_custom:true}}));
const records = notices.map((n,i)=>({question_id:n.question.question_id,notification_id:n.notification_id,current_thread_id:i===2?RECORD:NATIVE,state:'open',envelope:{title:n.title}}));
const listeners = new Set(), loaded = new Set();
window.PentacleChatStore = {
  getState:()=>({sessions,drafts:{},connected:true}),getLimits:()=>[],subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn);},
  getTurnPhase:()=>'idle',getTurnState:()=>({phase:'idle'}),getWorkingElapsedMs:()=>null,canSendQueuedNow:()=>false,
  selectSessionDetail:id=>({streamId:id,transcriptItems:id===A.stream_id&&loaded.has(id)?items:[],remainingCount:0}),
  setFocusedChatStreams(ids){proof.focus=ids;},applyFrame(){},sendTurn(){throw Error('Unexpected send');},
};
window.cc = {
  getBuild:async()=>null,getChatStreamState:async()=>({connected:true,sessions}),webConnectionState:()=>({open:true,epoch:1}),
  promptList:()=>answer('open questions',{type:'prompt.list.ok',ok:true,questions:records}),
  notificationList:()=>answer('notices',{ok:true,notifications:notices}),
  onChatStreamFrame(){},onPtyData(){},onDisconnect(){},
  requestStreamEvents:args=>answer('chat history '+args.streamId,()=>{loaded.add(args.streamId);for(const fn of listeners)fn();return {ok:true,complete:true,stream_id:args.streamId};}),
  threadScopeGet:()=>{proof.scopes=(proof.scopes||0)+1;return new Promise(r=>setTimeout(()=>{proof.scopes--;r({namespace:'a'.repeat(64),connectionGeneration:'1'});},delay*(Number(slow.account)||1)));},
  threadList:()=>answer('thread list',()=>({...wire.list,threads:[{...wire.list.threads[0],stream_id:'fixture:assistant',title:'Thread with a chat',waiting:true},
    {...wire.list.threads[0],stream_id:'fixture:assistant',thread_id:RECORD,canonical_thread_id:RECORD,title:'Thread from the record',waiting:true,filing:{...wire.list.threads[0].filing,mark:RECORD},last_visible_at:'2026-12-20T02:00:06Z',qualified_lead:B}],start_protocol:'composite_v2',chat_spawn:true})),
  threadShow:(ns,id)=>answer('thread details',()=>({...wire.show,stream_id:'fixture:assistant',thread_id:id,canonical_thread_id:id,state:'open',title:id===NATIVE?'Thread with a chat':'Thread from the record',filing:{...wire.show.filing,mark:id},
    lead:id===NATIVE?A:B,lead_qualifies:true,append_protocol:'composite_v2',pending_protocol:'composite_v2',waiting_for_operator:asked[id],...(id===NATIVE?{chat:A,append_target:null}:{append_target:B})})),
  threadTimeline:(ns,id,after)=>answer('thread messages'+(after?' older':''),()=>{const rows=timelines[id],last=rows.at(-1);return {...wire.timeline,entries:after?[]:structuredClone(rows),has_more:false,next_key:after?after:[last.happened_at,last.subject_id,last.subject_kind,last.subject_stream]};}),
  threadSummary:(ns,thread_id,request_id)=>answer('objective, decisions, checks',()=>({type:'thread_ledger.thread.status.ok',thread_id,request_id,...summaryFor(thread_id)})),
  threadQuestion:(ns,question_id,request_id)=>answer('one question',()=>({type:'prompt.status.ok',request_id,question:records.find(r=>r.question_id===question_id)})),
  threadPending:(ns,thread_id,request_id)=>answer('pending messages',()=>({type:'thread_ledger.thread.pending.v2.ok',thread_id,request_id,pending:[],next_key:null})),
  threadAppend:async()=>{throw Error('Unexpected send');},chatSpawnCatalog:async()=>({ok:true,catalog:{catalog_version:'v1',profiles:{},models:{}}}),
};
// What stands on the screen in each frame, written down only when it changed.
const shown = el => !!el && !el.closest('[hidden]') && el.getClientRects().length>0;
let last = '';
window.record = tag => { proof.marks=[]; proof.reads.length=0; proof.zero=now(); proof.tag=tag; last=''; };
function look(){
  const card=[...document.querySelectorAll('.chat-card:not([hidden])')].find(c=>c.dataset.pane!=='assistant'&&shown(c));
  const scroller=card&&[...card.querySelectorAll('.threads-history,.thread')].find(shown);
  const rows=scroller?[...scroller.querySelectorAll('[data-transcript-key]')].filter(shown):[];
  const top=scroller?.getBoundingClientRect().top;
  const anchor=rows.find(r=>/Note 28\./.test(r.textContent));
  const first=rows.find(r=>/Note 2\./.test(r.textContent));
  const box=card&&[...card.querySelectorAll('[data-next-message]')].find(shown);
  const view={card:!!card,title:card?.querySelector('h1,h2,.chat-title,.threads-title')?.textContent?.trim().slice(0,40)||'',rows:rows.length,
    linked:scroller?(scroller.textContent.match(/Original idea|passed this on|go out today|checks that now/g)||[]).length:0,
    lines:scroller?[...scroller.querySelectorAll('.thread-event-line')].filter(shown).length:0,
    questions:card?[...card.querySelectorAll('.next-question-card')].filter(shown).length:0,box:!!box&&!box.disabled,
    ring:card?[...card.querySelectorAll('.next-ring')].filter(shown).length:0,
    anchorY:anchor?Math.round(anchor.getBoundingClientRect().top-top):null,endY:rows.length?Math.round(rows.at(-1).getBoundingClientRect().bottom-top):null,height:scroller?.scrollHeight||0,bottom:scroller?Math.round(scroller.scrollHeight-scroller.clientHeight-scroller.scrollTop):null};
  const text=JSON.stringify(view);
  if(text!==last){last=text;proof.marks.push({at:now(),...view});}
}
// A new observer reports last in its frame, after those of the page and right before the paint.
(function frame(){requestAnimationFrame(()=>{const last=new ResizeObserver(()=>{last.disconnect();look();});last.observe(document.body);frame();});})();
require('../../renderer/next/entry');
