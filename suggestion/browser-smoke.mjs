import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright';
const tmp = await mkdtemp(join(process.env.TMPDIR,'nashmesh-browser-'));
const base='http://127.0.0.1:8376';
const fixture=spawn('python3',['suggestion/browser_fixture.py',join(tmp,'db')],{stdio:'ignore'});
const issue = async () => fetch(base+'/bot/invite',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer fixture-only'},body:JSON.stringify({guild:'1',user:'2'})});
let browser;
try {
  let invite;
  for(let i=0;i<20;i++) {try{const r=await issue();if(r.ok){invite=(await r.json()).invite;break;}}catch{}await new Promise(r=>setTimeout(r,150));}
  assert.ok(invite,'Standalone suggestion fixture started');
  browser=await chromium.launch();
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const browserErrors=[];
  page.on('pageerror',error=>browserErrors.push(error.message));
  page.on('console',message=>{if(message.type()==='error'&&message.text().includes('Content Security Policy'))browserErrors.push(message.text());});
  await page.goto(base+'/#invite='+invite);
  await page.getByLabel('What would you like NashMesh to change?').waitFor();
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({width,height:844});
    const theme=await page.evaluate(async()=>{
      await document.fonts.ready;
      return {logo:document.querySelector('.brand img').naturalWidth, ink:getComputedStyle(document.body).backgroundColor,
        fonts:[...document.fonts].filter(f=>f.family==='Fira Mono').map(f=>f.status),
        fits:document.documentElement.scrollWidth===document.documentElement.clientWidth};
    });
    assert.deepEqual(theme,{logo:216,ink:'rgb(0, 0, 0)',fonts:['loaded','loaded'],fits:true});
  }
  await page.setViewportSize({width:390,height:844});
  if(process.env.NASHMESH_QA_SCREENSHOT) await page.screenshot({path:process.env.NASHMESH_QA_SCREENSHOT,fullPage:true});
  await page.getByLabel('What would you like NashMesh to change?').fill('Improve the map legend.');
  await page.getByRole('button',{name:'Start interview'}).click();
  for(let i=1;i<=4;i++){
    await page.getByLabel(`What should detail ${i} be?`).fill(`Detail ${i}`);
    await page.getByRole('button',{name:'Continue'}).click();
  }
  await page.getByLabel('What should detail 5 be?').fill('Repeater colors.');
  await page.getByRole('button',{name:'Draft now'}).click();
  await page.getByLabel('Title').fill('My edited title');
  const destination=page.getByLabel('Public GitHub repository');
  assert.equal(await destination.inputValue(),'nashmesh/CoreScope');
  await page.getByRole('checkbox',{name:/publicly to nashmesh\/CoreScope/}).check();
  await destination.selectOption('nashmesh/nashmesh.github.io');
  assert.equal(await page.getByRole('checkbox',{name:/publicly to nashmesh\/nashmesh.github.io/}).isChecked(),false);
  await page.getByRole('checkbox').check();
  page.once('dialog',dialog=>dialog.dismiss());
  await page.getByRole('button',{name:'Back to interview'}).click();
  assert.equal(await page.getByLabel('Title').inputValue(),'My edited title');
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'Back to interview'}).click();
  await page.getByRole('button',{name:'Draft now'}).click();
  assert.equal(await page.getByRole('checkbox').isChecked(),false);
  await page.getByLabel('Title').fill('Better map legend');
  await page.getByRole('button',{name:'Submit to GitHub'}).click();
  await page.getByText('Confirm that your suggestion can be posted publicly to GitHub.').waitFor();
  await page.getByRole('checkbox').check();
  await page.getByRole('button',{name:'Submit to GitHub'}).click();
  await page.getByText('Thanks — your suggestion is queued for GitHub.',{exact:false}).waitFor();
  await page.goto(base+'/#invite='+invite); await page.reload();
  await page.getByText('This invitation is closed. The suggestion has already been submitted.').waitFor();
  assert.deepEqual(browserErrors,[]);
  console.log('Brand assets and layout verified at 320, 390 and 1280 px. Mobile interview, editable draft, consent, queue and invite closure verified.');
}finally{await browser?.close();fixture.kill();await rm(tmp,{recursive:true,force:true});}
