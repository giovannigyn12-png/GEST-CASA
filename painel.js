'use strict';
const TYPES = ['Contribuicao', 'Pagamento direto', 'Saida carteira', 'Reembolso', 'Outra entrada', 'Outra saida'];
function assert(ok, text){if(!ok) throw new Error(text);}
const monthOf = date => String(date).slice(0,7);
function validDate(s){return /^\d{4}-\d{2}-\d{2}$/.test(s)&&new Date(s+'T12:00:00Z').toISOString().slice(0,10)===s;}
function validate(data){
  assert(data && Array.isArray(data.members)&&Array.isArray(data.expenses)&&Array.isArray(data.ledger),'Planilha incompleta.');
  assert(data.members.length>0&&data.members.length<=20,'Cadastre entre 1 e 20 moradores.');
  const unique=(rows,label)=>{let ids=new Set();for(const r of rows){assert(typeof r.id==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(r.id),'ID inválido em '+label);assert(!ids.has(r.id),'ID duplicado em '+label+': '+r.id);ids.add(r.id);}return ids;};
  const members=unique(data.members,'Moradores'), expenses=unique(data.expenses,'Despesas'); unique(data.ledger,'Lancamentos');
  assert(data.members.some(m=>m.active),'Mantenha pelo menos um morador ativo.');
  for(const m of data.members) assert(typeof m.name==='string'&&m.name.trim().length>0&&m.name.length<=80,'Nome inválido.');
  const cents=x=>Number.isSafeInteger(x)&&x>=0&&x<=100000000;
  assert(Number.isSafeInteger(data.config.openingBalance)&&Math.abs(data.config.openingBalance)<=100000000,'Saldo inicial inválido.');
  assert(String(data.config.pixKey||'').length<=200,'Chave Pix muito longa.');
  assert(!data.config.pixQr||/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(data.config.pixQr),'Use uma imagem PNG, JPG ou WEBP para o QR Code.');
  assert(String(data.config.pixQr||'').length<2000000,'QR Code muito grande.');
  for(const e of data.expenses){assert(e.description&&e.description.length<=180,'Descrição de despesa inválida.');assert(/^\d{4}-\d{2}$/.test(e.month)&&Number(e.month.slice(5))>=1&&Number(e.month.slice(5))<=12,'Competência inválida.');assert(validDate(e.due),'Vencimento inválido: '+e.id);assert(cents(e.amount),'Valor inválido: '+e.id);}
  for(const p of data.ledger){assert(TYPES.includes(p.type),'Tipo de lançamento inválido: '+p.id);assert(cents(p.amount)&&p.amount>0,'Valor de lançamento deve ser positivo.');assert(validDate(p.date),'Data inválida: '+p.id);assert(/^\d{4}-(0[1-9]|1[0-2])$/.test(p.month),'Competência de lançamento inválida.');if(['Contribuicao','Pagamento direto','Reembolso'].includes(p.type))assert(members.has(p.memberId),'Morador desconhecido: '+p.id);if(['Pagamento direto','Saida carteira'].includes(p.type))assert(expenses.has(p.expenseId),'Despesa desconhecida: '+p.id);assert(!p.id.startsWith('web_'),'Prefixo web_ reservado aos pagamentos recebidos pelo site.');}
  return data;
}
function effectiveLedger(data, submissions=[]){
  const out=[...data.ledger];
  for(const s of submissions){if(s.kind==='payment'&&data.decisions?.[s.id]==='Aprovado')out.push({id:'web_'+s.id,type:s.type,memberId:s.memberId,expenseId:s.expenseId||'',month:s.month,date:s.date,amount:s.amount,note:s.message||'',receipt:s.receipt?'/api/receipts/'+s.id:''});}
  return out;
}
function validateSettlements(data,submissions=[]){
  const rows=effectiveLedger(data,submissions);const ids=new Set();
  for(const p of rows){assert(!ids.has(p.id),'Lançamento duplicado.');ids.add(p.id);}
  for(const e of data.expenses){const paid=rows.filter(p=>p.expenseId===e.id&&['Pagamento direto','Saida carteira'].includes(p.type)).reduce((a,p)=>a+p.amount,0);assert(paid<=e.amount,'Pagamentos superam a despesa '+e.description+'. Corrija os lançamentos ou a validação.');}
  for(const p of rows){if(['Pagamento direto','Saida carteira'].includes(p.type))assert(data.expenses.some(e=>e.id===p.expenseId),'Pagamento aprovado sem despesa: '+p.id);if(['Contribuicao','Pagamento direto','Reembolso'].includes(p.type))assert(data.members.some(m=>m.id===p.memberId),'Pagamento aprovado sem morador.');}
}
function calculate(data,submissions=[],month){
  const ledger=effectiveLedger(data,submissions);const members=data.members.filter(m=>m.active);const expenses=data.expenses.filter(e=>e.month===month);const total=expenses.reduce((a,e)=>a+e.amount,0);
  const inflow=p=>['Contribuicao','Outra entrada'].includes(p.type)?p.amount:0;
  const outflow=p=>['Saida carteira','Reembolso','Outra saida'].includes(p.type)?p.amount:0;
  const monthRows=ledger.filter(p=>monthOf(p.date)===month);
  const wallets=members.map((m,i)=>{const share=Math.floor(total/members.length)+(i<total%members.length?1:0);const rows=ledger.filter(p=>p.memberId===m.id&&p.month===month);const transferred=rows.filter(p=>p.type==='Contribuicao').reduce((a,p)=>a+p.amount,0);const direct=rows.filter(p=>p.type==='Pagamento direto').reduce((a,p)=>a+p.amount,0);const refunds=rows.filter(p=>p.type==='Reembolso').reduce((a,p)=>a+p.amount,0);const credited=transferred+direct-refunds;return {...m,share,transferred,direct,refunds,credited,remaining:Math.max(share-credited,0),credit:Math.max(credited-share,0),status:credited>=share?(share?'Em dia':'Sem despesas'):(credited>0?'Parcial':'Pendente')};});
  const localToday=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const expenseRows=expenses.map(e=>{const paid=ledger.filter(p=>p.expenseId===e.id&&['Pagamento direto','Saida carteira'].includes(p.type)).reduce((a,p)=>a+p.amount,0);return {...e,paid,remaining:e.amount-paid,status:paid===e.amount?'Pago':paid>0?'Parcial':e.due<localToday?'Vencida':'Em aberto'};});
  let balance=data.config.openingBalance;const cashFlow=ledger.filter(p=>inflow(p)||outflow(p)).sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id)).map(p=>{balance+=inflow(p)-outflow(p);return {...p,inflow:inflow(p),outflow:outflow(p),balance};});
  return {month,total,walletBalance:balance,inflow:monthRows.reduce((a,p)=>a+inflow(p),0),outflow:monthRows.reduce((a,p)=>a+outflow(p),0),wallets,expenses:expenseRows,cashFlow:cashFlow.filter(p=>monthOf(p.date)===month),ledger,pending:submissions.filter(s=>s.kind==='payment'&&(!data.decisions?.[s.id]||data.decisions[s.id]==='Pendente')).length};
}

const house="<svg viewBox=\"0 0 24 24\" width=\"27\" height=\"27\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M3 10 12 3l9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z\"/><path d=\"M8 14l3 3 5-6\"/></svg>";
const $=s=>document.querySelector(s),esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=v=>(v/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'}),today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()),date=s=>s?new Date(s.slice(0,10)+'T12:00:00').toLocaleDateString('pt-BR'):'—';
let current=null,filterText='',filterStatus='';

const name=id=>current?.data.members.find(m=>m.id===id)?.name||'Carteira';
const titleMonth=()=>new Date($('#month').value+'-02T12:00:00').toLocaleDateString('pt-BR',{month:'long',year:'numeric'});

function summary(){
 const s=calculate(current.data,current.submissions,$('#month').value);return {...s,balance:s.walletBalance,flow:s.cashFlow};
}
function badge(s){return '<span class="badge '+(['Pago','Em dia','Aprovado'].includes(s)?'good':['Vencida','Rejeitado'].includes(s)?'bad':s==='Sem despesas'?'neutral':'')+'">'+esc(s)+'</span>';}
const empty=(title,text)=>'<div class="empty"><h3>'+esc(title)+'</h3>'+esc(text)+'</div>';

function intro(sub='Confira as contas e a parte de cada morador.'){return '<section class="intro"><div><div class="month-caption">'+esc(titleMonth())+'</div><p>'+esc(sub)+'</p></div><span class="tag">'+current.data.members.filter(m=>m.active).length+' moradores | divisão igual</span></section>';}
function expenseList(s){return s.expenses.slice(0,5).map(e=>'<div class="list-row"><span class="cat-icon">'+esc(e.category.slice(0,1))+'</span><div class="row-main"><strong>'+esc(e.description)+'</strong><small>'+esc(e.category)+' | vence '+date(e.due)+'</small></div><div class="row-value">'+money(e.amount)+'<small>'+badge(e.status)+'</small></div></div>').join('')||empty('Nenhuma despesa neste mês','Escolha outro mês para consultar as despesas já cadastradas.');}
function flowChart(s){const max=Math.max(s.inflow,s.outflow,1);return '<div class="flow-overview"><div><span class="small muted">Entradas do mês</span><span class="flow-number positive">'+money(s.inflow)+'</span></div><div><span class="small muted">Saídas do mês</span><span class="flow-number">'+money(s.outflow)+'</span></div></div><div class="bar-row"><span>Entradas</span><span class="bar-track"><i style="width:'+s.inflow/max*100+'%"></i></span><b>'+money(s.inflow)+'</b></div><div class="bar-row"><span>Saídas</span><span class="bar-track"><i class="out" style="width:'+s.outflow/max*100+'%"></i></span><b>'+money(s.outflow)+'</b></div><p class="small muted">Pagamentos diretos abatem contribuições e não movimentam o caixa.</p>';}
function render(){if(!current)return;const page=currentPage,s=summary(),titles={inicio:'Visão geral',despesas:'Despesas da casa',carteiras:'Contribuições',fluxo:'Fluxo de caixa',recados:'Comentários',gerenciar:'Área de gestão'};$('#pageTitle').textContent=titles[page]||titles.inicio;document.querySelectorAll('nav a').forEach(a=>a.classList.toggle('active',a.dataset.page===page));let html='';
 if(page==='inicio')html=intro()+'<div class="grid kpis"><article class="card kpi featured"><small>Saldo atual da carteira</small><strong>'+money(s.balance)+'</strong><p>Dinheiro disponível, após validação</p></article><article class="card kpi"><small>Despesas do mês</small><strong>'+money(s.total)+'</strong><p>'+s.expenses.length+' contas cadastradas</p></article><article class="card kpi"><small>Falta contribuir</small><strong>'+money(s.wallets.reduce((a,m)=>a+m.remaining,0))+'</strong><p>Soma das parcelas pendentes</p></article><article class="card kpi"><small>Contas ainda em aberto</small><strong>'+money(s.expenses.reduce((a,e)=>a+e.remaining,0))+'</strong><p>Valores ainda não quitados</p></article></div><div class="grid two-cols"><div class="stack"><section class="card"><div class="card-heading"><div><h2>Quem já contribuiu</h2><p>Transferências e contas pagas diretamente</p></div><a href="#carteiras">Ver detalhes</a></div><div class="people">'+s.wallets.map(m=>'<div class="person-row"><span class="avatar">'+esc(m.name[0])+'</span><div><strong>'+esc(m.name)+'</strong><small>'+money(m.credited)+' de '+money(m.share)+'</small><div class="progress"><i style="width:'+Math.min(m.share?Math.max(m.credited,0)/m.share*100:0,100)+'%"></i></div></div><div class="person-amount">'+badge(m.status)+'<small style="margin-top:6px">'+(m.remaining?money(m.remaining)+' pendente':m.credit?money(m.credit)+' de crédito':'Sem pendência')+'</small></div></div>').join('')+'</div></section><section class="card"><div class="card-heading"><h2>Despesas do mês</h2><a href="#despesas">Ver todas</a></div>'+expenseList(s)+'</section></div><div><section class="card"><div class="card-heading"><h2>Dinheiro que entrou e saiu</h2></div>'+flowChart(s)+'</section>'+'</div></div>';
 else if(page==='despesas'){
 html=intro('Confira os vencimentos e os pagamentos que já foram validados.')+'<div class="filters"><input id="expenseSearch" aria-label="Buscar despesa" placeholder="Buscar despesa ou categoria" value="'+esc(filterText)+'"><select id="expenseStatus" aria-label="Filtrar situação"><option value="">Todas as situações</option>'+['Em aberto','Vencida','Parcial','Pago'].map(v=>'<option '+(filterStatus===v?'selected':'')+'>'+v+'</option>').join('')+'</select></div><div class="grid expense-grid">';const filtered=s.expenses.filter(e=>(e.description+' '+e.category).toLowerCase().includes(filterText.toLowerCase())&&(!filterStatus||e.status===filterStatus));html+=filtered.map(e=>'<article class="card"><div class="card-heading"><span class="tag">'+esc(e.category)+'</span>'+badge(e.status)+'</div><h2>'+esc(e.description)+'</h2><div class="expense-amount">'+money(e.amount)+'</div><div class="expense-meta"><span>Vencimento</span><b>'+date(e.due)+'</b></div><div class="expense-meta"><span>Já quitado</span><b>'+money(e.paid)+'</b></div><div class="expense-meta"><span>Falta pagar</span><b>'+money(e.remaining)+'</b></div><div class="actions"><button class="secondary" data-detail="'+e.id+'">Ver detalhes</button></div></article>').join('')+'</div>';if(!filtered.length)html+=empty('Nenhuma conta encontrada','Confira o mês ou ajuste os filtros de busca.');}
 else if(page==='carteiras')html=intro('Sua parcela diminui quando uma transferência ou conta paga é validada.')+'<div class="grid wallet-grid">'+s.wallets.map(m=>'<article class="card"><div class="wallet-header"><span class="avatar">'+esc(m.name[0])+'</span><div><h2>'+esc(m.name)+'</h2>'+badge(m.status)+'</div></div><span class="small muted">Falta contribuir neste mês</span><div class="wallet-value">'+money(m.remaining)+'</div><div class="progress"><i style="width:'+Math.min(m.share?Math.max(m.credited,0)/m.share*100:0,100)+'%"></i></div><div style="margin-top:23px"><div class="wallet-detail"><span>Parcela do mês</span><b>'+money(m.share)+'</b></div><div class="wallet-detail"><span>Transferido para a carteira</span><b>'+money(m.transferred)+'</b></div><div class="wallet-detail"><span>Contas pagas diretamente</span><b>'+money(m.direct)+'</b></div><div class="wallet-detail"><span>Reembolsos recebidos</span><b>'+money(m.refunds)+'</b></div><div class="wallet-detail"><span>Crédito a compensar</span><b>'+money(m.credit)+'</b></div></div></article>').join('')+'</div><div class="notice wide">A parcela é dividida igualmente, com ajuste de até R$ 0,01 para fechar o total. Os créditos ficam disponíveis para compensação ou reembolso.</div><section class="card wide"><div class="card-heading"><h2>Pagamentos validados</h2></div>'+ledgerTable(s.ledger.filter(p=>p.month===$('#month').value&&['Contribuicao','Pagamento direto','Reembolso'].includes(p.type)))+'</section>';
 else if(page==='fluxo')html=intro('Movimentações reais da carteira, pela data em que aconteceram.')+'<div class="grid kpis"><article class="card kpi featured"><small>Saldo atual acumulado</small><strong>'+money(s.balance)+'</strong><p>Inclui todos os meses cadastrados</p></article><article class="card kpi"><small>Entradas neste mês</small><strong>'+money(s.inflow)+'</strong></article><article class="card kpi"><small>Saídas neste mês</small><strong>'+money(s.outflow)+'</strong></article><article class="card kpi"><small>Resultado do mês</small><strong>'+money(s.inflow-s.outflow)+'</strong></article></div><section class="card"><div class="card-heading"><h2>Extrato da carteira</h2><button class="secondary" id="exportFlow">Baixar CSV</button></div>'+(s.flow.length?'<div class="table-scroll"><table><thead><tr><th>Data</th><th>Descrição</th><th>Morador</th><th class="money">Entrada</th><th class="money">Saída</th><th class="money">Saldo após lançamento</th></tr></thead><tbody>'+s.flow.map(p=>'<tr><td>'+date(p.date)+'</td><td>'+esc(p.type)+'<br><small class="muted">'+esc(p.note||p.message||'')+'</small></td><td>'+esc(name(p.memberId))+'</td><td class="money positive">'+(p.inflow?money(p.inflow):'—')+'</td><td class="money">'+(p.outflow?money(p.outflow):'—')+'</td><td class="money"><b>'+money(p.balance)+'</b></td></tr>').join('')+'</tbody></table></div>':empty('Nenhuma movimentação neste mês','As transferências e saídas validadas aparecerão aqui.'))+'</section><div class="notice wide">Uma conta paga diretamente pelo morador não passa pela carteira. Ela aparece nas contribuições e na situação da despesa.</div>';


 $('#content').innerHTML=html;bindPage();
}

function ledgerTable(rows){return rows.length?'<div class="table-scroll"><table><thead><tr><th>Quando</th><th>Morador</th><th>Tipo</th><th>Despesa</th><th class="money">Valor</th></tr></thead><tbody>'+rows.map(p=>'<tr><td>'+date(p.date)+'</td><td>'+esc(name(p.memberId))+'</td><td>'+esc(p.type)+'</td><td>'+esc(current.data.expenses.find(e=>e.id===p.expenseId)?.description||'Contribuição geral')+'</td><td class="money">'+money(p.amount)+'</td></tr>').join('')+'</tbody></table></div>':empty('Nenhum pagamento validado','Os valores entram aqui depois da conferência.');}

function toast(text){$('#toast').textContent=text;$('#toast').hidden=false;setTimeout(()=>$('#toast').hidden=true,6500);}
function download(filename,text,type){const url=URL.createObjectURL(new Blob([text],{type}));const a=document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function downloadCSV(filename,headers,rows){const cell=v=>'"'+String(v??'').replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"';download(filename,'\uFEFF'+[headers,...rows].map(r=>r.map(cell).join(';')).join('\r\n'),'text/csv;charset=utf-8');}

const siteRoot = 'https://giovannigyn12-png.github.io/GEST-CASA/';
const fragment = () => new URLSearchParams(location.hash.slice(1));
const tokenFrom = raw => new URLSearchParams(raw.trim().split('#').pop()).get('casa') || '';
const unbase = value => {
    const safe = value.replace(/-/g,'+').replace(/_/g,'/');
    return Uint8Array.from(atob(safe.padEnd(Math.ceil(safe.length / 4) * 4, '=')), c => c.charCodeAt(0));
};
let family = fragment().get('casa') || '';
let currentPage = fragment().get('aba') || 'inicio';
let fetched = false, pending = false;
const validPage = p => ['inicio','despesas','carteiras','fluxo'].includes(p) ? p : 'inicio';
const urlFor = (p, m) => '#casa=' + family + '&aba=' + validPage(p) + '&mes=' + m;
function locked(message = '') {
    current = null;
    document.body.classList.add('locked');
    $('#content').innerHTML = '<section class="card entry"><div class="house-badge">'+house+'</div><div class="eyebrow">GEST-CASA</div><h1>Contas da casa</h1><p>Abra o link completo que você recebeu ou cole-o aqui para consultar as despesas e contribuições.</p><form id="unlock"><label for="family-link">Link da família</label><input type="password" autocomplete="off" placeholder="Cole o link completo" id="family-link" required><button class="primary full">Acessar a casa</button></form><p class="gate-error" role="alert"></p><small>Para proteger os dados, compartilhe o link apenas com os moradores.</small></section>';
    $('.gate-error').textContent=message;
    $('#unlock').onsubmit= e => {
        e.preventDefault();
        const t = tokenFrom($('#family-link').value);
        if(!/^[\w-]{43}$/.test(t)) {$('.gate-error').textContent='Confira se copiou o link até o fim.';return;}
        family=t;
        history.replaceState(null,'','#casa='+t);
        load();
    };
}
function availableMonths(){
    return [...new Set([...current.data.expenses,...current.data.ledger].map(e=>e.month).concat([current.month]))].sort().reverse();
}
function showPage(){
    if(!current)return;
    document.body.classList.remove('locked');
    currentPage=validPage(currentPage);
    const m=$('#month').value;
    render();
    document.querySelectorAll('a[href^="#"]').forEach(a=>{
        const href = a.getAttribute('href');
        const page = a.dataset.page || (a.classList.contains('brand') ? 'inicio':href.slice(1));
        a.setAttribute('href',urlFor(page,m));
        if(a.dataset.page){
            if(page===currentPage)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');
        }
    });
    const el=$('#monthList');
    el.innerHTML='';
    for(const month of availableMonths()){
        const b=document.createElement('button'); b.type='button';
        b.textContent=new Date(month+'-02T12:00:00').toLocaleDateString('pt-BR',{month:'long',year:'numeric'});
        b.setAttribute('aria-pressed',String(m===month));
        b.onclick=()=>changeMonth(month);
        el.appendChild(b);
    }
    history.replaceState(null,'',urlFor(currentPage,m));
}
function changeMonth(month){
    if(!/^\d{4}-(0[1-9]|1[012])$/.test(month))return;
    $('#month').value=month;
    filterStatus='';filterText='';
    showPage();
}
function bindPage(){
    if($('#expenseSearch'))$('#expenseSearch').oninput=e=>{filterText=e.target.value;const pos=e.target.selectionStart;showPage();$('#expenseSearch').focus();$('#expenseSearch').setSelectionRange(pos,pos);};
    if($('#expenseStatus'))$('#expenseStatus').onchange=e=>{filterStatus=e.target.value;showPage();};
    if($('#exportFlow'))$('#exportFlow').onclick=()=>downloadCSV('Fluxo-'+$('#month').value+'.csv',['Data','Tipo','Morador','Entrada','Saída','Saldo'],summary().flow.map(p=>[p.date,p.type,name(p.memberId),p.inflow/100,p.outflow/100,p.balance/100]));
    document.querySelectorAll('[data-detail]').forEach(b=>b.onclick=()=>{
        const e=summary().expenses.find(v=>v.id===b.dataset.detail);
        if(!e)return;
        $('#detailTitle').textContent=e.description;
        const history=summary().ledger.filter(p=>p.expenseId===e.id);
        $('#detailBody').innerHTML='<div class="wallet-detail"><span>Vencimento</span><b>'+date(e.due)+'</b></div><div class="wallet-detail"><span>Valor da conta</span><b>'+money(e.amount)+'</b></div><div class="wallet-detail"><span>Pago</span><b>'+money(e.paid)+'</b></div><div class="wallet-detail"><span>Em aberto</span><b>'+money(e.remaining)+'</b></div><h3 class="wide">Pagamentos validados</h3>'+ledgerTable(history);
        attachDetails(e);
        $('#detailModal').showModal();
    });
}
async function snapshotLoad(){
    if(pending)return;
    if(!/^[\w-]{43}$/.test(family)){locked();return;}
    pending=true;
    $('#refresh').disabled=true;
    try{
        const r=await fetch('dados.json',{cache:'no-store'});
        if(!r.ok)throw Error('snapshot');
        const payload=await r.json();
        if(payload.v!==1)throw Error('snapshot');
        const key=await crypto.subtle.importKey('raw',unbase(family),{name:'AES-GCM'},false,['decrypt']);
        const buf=await crypto.subtle.decrypt({name:'AES-GCM',iv:unbase(payload.iv),additionalData:new TextEncoder().encode('GEST-CASA-v1')},key,unbase(payload.data));
        const data=JSON.parse(new TextDecoder().decode(buf));
        validate(data.data); validateSettlements(data.data,data.submissions);
        const changed = !current || current.updatedAt!==data.updatedAt;
        current=data;
        if(!fetched){
            const m=fragment().get('mes');
            $('#month').value=/^\d{4}-(0[1-9]|1[012])$/.test(m||'')?m:current.month;
            fetched=true;
        }
        $('#syncLine').textContent='Planilha publicada em '+new Date(current.updatedAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo',dateStyle:'short',timeStyle:'short'})+' · Somente consulta';
        $('#error').hidden=true;
        if(changed) showPage();
    }catch(e){
        if(current){
            $('#error').hidden=false;
            $('#error').textContent='A última atualização falhou. Continuamos mostrando os dados que você abriu antes.';
        }else{
            locked(e.name==='OperationError'?'O link não corresponde a esta casa. Confira o link completo.':'Não foi possível carregar a planilha. Abra o link novamente.');
        }
    }finally{$('#refresh').disabled=false;pending=false;}
}
$('#month').onchange=()=>changeMonth($('#month').value);
$('#refresh').onclick=()=>load();
$('#closeDetail').onclick=()=>$('#detailModal').close();
$('#copyLink').onclick=async()=>{
    const link=siteRoot+'#casa='+family;
    try{await navigator.clipboard.writeText(link);toast('Link da família copiado.');}catch{window.prompt('Copie o link da família',link);}
};
window.addEventListener('hashchange',()=>{
    const params=fragment();
    if(params.get('casa')!==family){location.reload();return;}
    currentPage=validPage(params.get('aba'));
    const month=params.get('mes');
    if(month&&/^\d{4}-(0[1-9]|1[012])$/.test(month))$('#month').value=month;
    filterText=''; filterStatus='';
    showPage();window.scrollTo(0,0);
});
const GAS_URL='https://script.google.com/macros/s/AKfycbyWAGJq4mFqYxDrQsel9kBYXZ0ZzHtB95QeGNU0ZmWwY4dqVVExvulsQnzPmF4JuRQPiQ/exec';
let online=false;
async function api(action,item){
  const raw=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('casa.v1/'+family));
  const token=Array.from(new Uint8Array(raw),x=>x.toString(16).padStart(2,'0')).join('');
  const response=await fetch(GAS_URL,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({action,token,item}),redirect:'follow',credentials:'omit',cache:'no-store'});
  const result=await response.json();
  if(!response.ok||result.ok===false)throw new Error(result.error||'Não foi possível conectar.');
  return result;
}
async function load(){
 if(pending)return;
 if(!/^[\w-]{43}$/.test(family)){locked();return;}
 pending=true;$('#refresh').disabled=true;
 try{
  const data=await api('read');
  validate(data.data);validateSettlements(data.data,data.submissions);
  current=data;online=true;
  if(!fetched){const m=fragment().get('mes');$('#month').value=/^\d{4}-(0[1-9]|1[0-2])$/.test(m||'')?m:current.month;fetched=true;}
  $('#syncLine').textContent='Conectado • Atualizado em '+new Date(data.updatedAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'});
  $('#error').hidden=true;$('#newSubmission').disabled=false;showPage();
 }catch(e){
  online=false;$('#newSubmission').disabled=true;
  pending=false;
  if(!current)await snapshotLoad();
  if(current){$('#syncLine').textContent='Consulta da última versão disponível • Envios temporariamente indisponíveis';$('#error').hidden=false;$('#error').textContent='Não foi possível conectar ao servidor. '+String(e.message||'Tente Atualizar.').slice(0,180);}
 }finally{pending=false;$('#refresh').disabled=false;}
}
const modal=$('#sendModal'), form=$('#sendForm');
let formId='';
function openSend(expense=''){
 if(!online){toast('Conecte ao servidor antes de enviar.');return;}
 form.reset();formId=crypto.randomUUID();
 form.elements.memberId.innerHTML=current.data.members.filter(m=>m.active).map(m=>'<option value="'+esc(m.id)+'">'+esc(m.name)+'</option>').join('');
 form.elements.expenseId.innerHTML='<option value="">Contribuição geral</option>'+summary().expenses.map(e=>'<option value="'+esc(e.id)+'">'+esc(e.description)+'</option>').join('');
 form.elements.expenseId.value=expense;form.elements.type.value=expense?'Pagamento direto':'Contribuicao';
 form.elements.date.value=today();$('#paymentFields').hidden=false;$('#sendStatus').textContent='';modal.showModal();
}
function attachDetails(e){
 const rows=current.submissions.filter(s=>s.expenseId===e.id);
 const section=document.createElement('section');
 section.innerHTML='<h3>Comentários e pagamentos enviados</h3>'+(rows.length?rows.map(s=>'<article class="comment"><b>'+esc(name(s.memberId))+'</b> · '+esc(s.kind==='comment'?'Comentário':current.data.decisions[s.id]||'Pendente')+'<p>'+esc(s.message)+(s.kind==='payment'?' · '+money(s.amount):'')+(s.receipt?' · Comprovante recebido':'')+'</p></article>').join(''):'<p>Nenhum envio.</p>')+'<button type="button" id="sendForExpense" class="primary">Enviar pagamento / comentário</button>';
 $('#detailBody').appendChild(section);
 $('#sendForExpense').onclick=()=>{$('#detailModal').close();openSend(e.id);};
}
$('#newSubmission').onclick=()=>openSend();
$('#closeSend').onclick=()=>modal.close();
form.elements.kind.onchange=()=>{$('#paymentFields').hidden=form.elements.kind.value==='comment';};
form.onsubmit=async e=>{
 e.preventDefault();
 const f=form.elements,k=f.kind.value, amount=Math.round(Number(f.amount.value)*100);
 if(k==='payment'&&(!(amount>0)||!f.date.value||(f.type.value==='Pagamento direto'&&!f.expenseId.value))){$('#sendStatus').textContent='Confira valor, data e despesa.';return;}
 const file=f.attachment.files[0];
 if(file&&file.size>5000000){$('#sendStatus').textContent='Anexo de até 5 MB.';return;}
 const item={id:formId,kind:k,memberId:f.memberId.value,expenseId:f.expenseId.value,month:$('#month').value,type:f.type.value,date:f.date.value,amount,message:f.message.value};
 $('#submitButton').disabled=true;$('#sendStatus').textContent='Enviando…';
 try{
 if(file){const data=await new Promise((resolve,reject)=>{let r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=reject;r.readAsDataURL(file);});item.file={mime:file.type,base64:data.split(',')[1]};}
 const r=await api('submit',item);if(!r.ok)throw Error(r.error||'Falha de envio.');
 modal.close();toast('Envio recebido. Pagamentos aguardam validação.');await load();
 }catch(err){$('#sendStatus').textContent='Não foi possível confirmar o envio. '+err.message;}finally{$('#submitButton').disabled=false;}
};

load();
setInterval(()=>{if(current&&!document.hidden&&!$('#detailModal').open&&!$('#sendModal').open)load();},120000);

