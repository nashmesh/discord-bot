(() => {
  const el=id=>document.getElementById(id), show=(id,on)=>{el(id).hidden=!on;};
  const parts=location.hash.slice(1).split('=');
  const key=parts[0]==='invite' ? parts[1]||'' : '';
  const answer=el('answer'), subject=el('subject'), body=el('body'), destination=el('destination'), consent=el('publish');
  let idea='', question='', turns=[], busy=false, originalTitle='', originalBody='';
  const status=text=>{el('status').textContent=text;};
  async function call(path,data={}) {
    const response=await fetch('/api/'+path,{method:'POST',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(55000),headers:{'X-Invite':key,'Content-Type':'application/json'},body: JSON.stringify(data)});
    const result=await response.json();
    if(!response.ok) { if(response.status===410){show('review',false);show('interview',false);} throw Error(result.error); }
    return result;
  }
  const controls=['next','skip','finish','manual','back','submit'];
  function lock(on){busy=on;for(const c of controls)el(c).disabled=on;destination.disabled=on;consent.disabled=on||!destination.value;}
  function updateConsent(){
    consent.checked=false;
    consent.disabled=busy||!destination.value;
    el('consent-text').textContent=destination.value
      ? `I agree to post this draft publicly to ${destination.value}. The bot will not include my Discord ID.`
      : 'Choose a repository before approving public posting.';
  }
  destination.onchange=updateConsent;
  function draft(title,text,repo=null,reason='Choose the repository that owns the change.'){
    originalTitle=subject.value=title;originalBody=body.value=text;
    destination.value=repo||''; if(destination.selectedIndex<0)destination.selectedIndex=0;
    el('routing-reason').textContent=reason;updateConsent();
    show('interview',false);show('review',true);subject.focus();
  }
  async function step(mode){
    if(busy)return;
    const value=answer.value.trim();
    if((!question||mode==='next')&&!value){status('Write a short answer first.');answer.focus();return;}
    const nextIdea=question?idea:value;
    const nextTurns=question&&(mode!=='finish'||value)?[...turns,{question,answer:mode==='skip'?'':value}]:turns;
    lock(true);status('Working on it…');
    try{
      const result=await call('interview',{idea:nextIdea,turns:nextTurns,finish:mode==='finish'});
      if(result.question){
        idea=nextIdea;turns=nextTurns;
        question=result.question;el('prompt').textContent=question;el('next').textContent='Continue';answer.value='';answer.maxLength=600;
        show('skip',true);show('finish',true);status(`Follow-up ${turns.length+1} of up to 8`);answer.focus();
      }else{status('Draft ready. Check it before sending.');draft(result.title,result.body,result.repo,result.reason);}
    } catch(error){status(error.message==='Failed to fetch'?'Could not connect. Your text is still here.':error.message);}
    finally{lock(false);}
  }
  el('next').onclick=()=>step('next');el('skip').onclick=()=>step('skip');el('finish').onclick=()=>step('finish');
  el('manual').onclick=()=>{status('');draft('',[idea,...turns.map(t=>t.answer),answer.value.trim()].filter(Boolean).join('\n\n'));};
  el('back').onclick=()=>{
    if((subject.value!==originalTitle||body.value!==originalBody)&&!window.confirm('Return to the interview? Regenerating the draft will replace the edits you made here.'))return;
    el('publish').checked=false;show('review',false);show('interview',true);status('');answer.focus();
  };
  el('submit').onclick=async()=>{
    if(busy)return;if(!subject.value.trim()||!body.value.trim()){status('Add a title and some details before sending.');return;}
    if(!destination.value){status('Choose the public GitHub repository before submitting.');destination.focus();return;}
    if(!consent.checked){status('Confirm that your suggestion can be posted publicly to GitHub.');return;}
    lock(true);status('Sending your suggestion…');
    try{await call('submit',{title:subject.value,body:body.value,publish:true,repo:destination.value});originalTitle=originalBody=subject.value=body.value=answer.value='';idea=question='';turns=[];show('review',false);show('intro',false);history.replaceState(null,'',location.pathname);status('Thanks — your suggestion is queued for GitHub. The Discord account that requested this invite can check /suggest status for the issue link. This invite is now closed.');}
    catch(error){status(error.message||'Not sent. Please try again.');}finally{lock(false);}
  };
  (async()=>{
    if(!key){show('intro',false);status('Open the private invitation link you were sent.');return;}
    try{
      await call('status');show('interview',true);status('');
    }catch(error){show('intro',false);status(error.message);}
  })();
})();
