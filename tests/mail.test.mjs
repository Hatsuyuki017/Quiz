import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mailer} from '../server/mail.mjs';

test('mail providers use one verified sender and never preview in production', async () => {
  const from='quiz@example.test', to='reader@example.test';
  const mail={to:[to],subject:'重置密码',text:'测试邮件'};
  assert.equal(mailer({MAIL_PREVIEW:'1'},true),null);
  assert.throws(()=>mailer({SENDGRID_API_KEY:'x'},true));
  assert.throws(()=>mailer({MAIL_FROM:from,SENDGRID_API_KEY:'x',RESEND_API_KEY:'y'},true));
  for (const provider of ['SENDGRID','RESEND']) {
    const config={MAIL_FROM:from,[provider+'_API_KEY']:'demo',MAIL_PREVIEW:'1'};
    let result;
    const send=mailer(config,true,async (url,params)=>{
      result={url,params,body:JSON.parse(params.body)};
      return new Response(null,{status:202});
    });
    await send(mail);
    assert.equal(result.params.headers.Authorization,'Bearer demo');
    assert.equal(result.params.redirect,'error');
    assert.equal(result.body.subject,mail.subject);
    if (provider==='SENDGRID') {
      assert.equal(result.url,'https://api.sendgrid.com/v3/mail/send');
      assert.equal(result.body.from.email,from);
      assert.deepEqual(result.body.personalizations,[{to:[{email:to}]}]);
      assert.equal(result.body.content[0].value,mail.text);
    } else {
      assert.equal(result.url,'https://api.resend.com/emails');
      assert.deepEqual(result.body,{...mail,from});
    }
    const fail=mailer(config,true,async ()=>new Response(null,{status:503}));
    await assert.rejects(fail(mail),/Mail delivery failed/);
  }
});
