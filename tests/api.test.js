// API tests (run via `npm test`, which starts the server + mocks).
const crypto = require("crypto"); let B, pass = 0, fail = 0;
const ok=(n,c,x="")=>{console.log((c?"PASS ":"FAIL ")+n+(c?"":" — "+x)); c?pass++:fail++};
const call=async(m,p,body,tok)=>{const r=await fetch(B+p,{method:m,headers:{"Content-Type":"application/json",...(tok?{Authorization:"Bearer "+tok}:{})},body:body?JSON.stringify(body):undefined});let j={};try{j=await r.json()}catch{};return {s:r.status,j}};
module.exports = async function run(base) {
 B = base; pass = 0; fail = 0;
 const cfg=(await call("GET","/api/config")).j; ok("config razorpay+sms+admin",cfg.razorpayKeyId==="rzp_test_x"&&cfg.otp==="sms"&&cfg.adminEnabled,JSON.stringify(cfg));
 const ph="9"+String(Date.now()).slice(-9);
 const su=await call("POST","/api/auth/signup",{name:"Pay Tester",phone:ph,password:"secret1"}); ok("signup",su.s===201); const T=su.j.token;
 // price tamper: client sends price 1, server must use catalog
 const items=[{key:"iphone-16-pro|Desert Titanium|128 GB",qty:1,price:1,variant:"128 GB • Desert Titanium"}];
 const o1=await call("POST","/api/orders",{items,deliveryMode:"Pickup",exchangeCredit:0,paymentMethod:"online"},T);
 ok("online order created with server price",o1.s===201&&o1.j.razorpay&&o1.j.razorpay.amount===(119900-3000)*100,JSON.stringify(o1.j).slice(0,200));
 ok("order awaiting payment",o1.j.order.status==="Awaiting Payment"&&o1.j.order.needsPayment);
 const bad=await call("POST","/api/orders/verify",{razorpay_order_id:o1.j.razorpay.orderId,razorpay_payment_id:"pay_1",razorpay_signature:"deadbeef"},T);
 ok("bad signature rejected",bad.s===400);
 const sig=crypto.createHmac("sha256","test_secret").update(o1.j.razorpay.orderId+"|pay_1").digest("hex");
 const good=await call("POST","/api/orders/verify",{razorpay_order_id:o1.j.razorpay.orderId,razorpay_payment_id:"pay_1",razorpay_signature:sig},T);
 ok("good signature → paid/confirmed",good.s===200&&good.j.order.status==="Confirmed"&&good.j.order.footerLeft==="Paid online",JSON.stringify(good.j));
 // other user can't verify
 const su2=await call("POST","/api/auth/signup",{name:"Other",phone:"9"+String(Date.now()+7).slice(-9),password:"secret1"});
 const steal=await call("POST","/api/orders/verify",{razorpay_order_id:o1.j.razorpay.orderId,razorpay_payment_id:"pay_1",razorpay_signature:sig},su2.j.token); ok("other user cannot claim order",steal.s===404);
 // store order, unknown product, empty cart
 const o2=await call("POST","/api/orders",{items:[{key:"deal|deal-iphone-15",qty:2}],paymentMethod:"store",exchangeCredit:99999},T); ok("store order, deal price, fake exchange ignored",o2.s===201&&o2.j.order.price===59900*2-3000&&o2.j.order.status==="Confirmed",JSON.stringify(o2.j).slice(0,200));
 ok("unknown product rejected",(await call("POST","/api/orders",{items:[{key:"hack|x|y"}]},T)).s===400);
 ok("empty cart rejected",(await call("POST","/api/orders",{items:[]},T)).s===400);
 // retry payment endpoint
 const o3=await call("POST","/api/orders",{items,paymentMethod:"online"},T); const rp=await call("POST","/api/orders/"+o3.j.order.ref+"/pay",null,T); ok("retry pay returns params",rp.s===200&&rp.j.razorpay.orderId===o3.j.razorpay.orderId);
 // webhook
 const wh=JSON.stringify({event:"payment.captured",payload:{payment:{entity:{id:"pay_w",order_id:o3.j.razorpay.orderId}}}});
 const badwh=await fetch(B+"/api/razorpay/webhook",{method:"POST",headers:{"x-razorpay-signature":"bad"},body:wh}); ok("webhook bad sig rejected",badwh.status===400);
 const wsig=crypto.createHmac("sha256","whsec").update(wh).digest("hex");
 const gw=await fetch(B+"/api/razorpay/webhook",{method:"POST",headers:{"x-razorpay-signature":wsig},body:wh}); ok("webhook good sig accepted",gw.status===200);
 let me=await call("GET","/api/me",null,T); ok("webhook marked order paid",me.j.orders.find(o=>o.ref===o3.j.order.ref).paymentStatus==="paid");
 // tickets
 const tk=await call("POST","/api/tickets",{serviceId:"screen",brand:"Samsung",mode:"Store Visit",date:"2026-12-25",slot:"10:30 AM"},T); ok("ticket created, server price",tk.s===201&&tk.j.ticket.price===Math.max(499,Math.round(2999*0.9/100)*100-1),JSON.stringify(tk.j));
 // OTP via mock twilio
 const os=await call("POST","/api/auth/otp/send",{phone:ph}); ok("otp send",os.s===200&&!os.j.demo,JSON.stringify(os));
 ok("otp wrong code",(await call("POST","/api/auth/otp/verify",{phone:ph,otp:"000000"})).s===401);
 const ov=await call("POST","/api/auth/otp/verify",{phone:ph,otp:"123456"}); ok("otp correct → session with orders",ov.s===200&&ov.j.orders.length>=3,JSON.stringify(ov.j).slice(0,100));
 ok("otp unknown phone 404",(await call("POST","/api/auth/otp/send",{phone:"9000000001"})).s===404);
 // state cannot forge orders
 await call("PUT","/api/state",{orders:[{id:"#FAKE",status:"Delivered"}],cart:[]},T); me=await call("GET","/api/me",null,T); ok("client cannot forge orders via /state",!me.j.orders.some(o=>o.id==="#FAKE"));
 // admin
 ok("admin endpoints need login",(await call("GET","/api/admin/orders")).s===401&&(await call("GET","/api/admin/orders",null,T)).s===401);
 ok("admin wrong password",(await call("POST","/api/admin/login",{password:"nope"})).s===401);
 const al=await call("POST","/api/admin/login",{password:"adminpw12"}); ok("admin login",al.s===200); const A=al.j.token;
 const sm=await call("GET","/api/admin/summary",null,A); ok("admin summary",sm.s===200&&sm.j.orders>=3&&sm.j.revenue>=(119900-3000)&&sm.j.customers>=2,JSON.stringify(sm.j));
 const ol=await call("GET","/api/admin/orders",null,A); ok("admin lists orders",ol.j.orders.length>=3);
 const up=await call("PATCH","/api/admin/orders/"+o2.j.order.ref,{status:"Delivered"},A); ok("admin marks delivered → store order paid",up.s===200&&up.j.order.paymentStatus==="paid");
 ok("admin invalid status",(await call("PATCH","/api/admin/orders/"+o2.j.order.ref,{status:"Bogus"},A)).s===400);
 const tu=await call("PATCH","/api/admin/tickets/"+tk.j.ticket.ref,{status:"In Progress"},A); ok("admin updates ticket",tu.s===200);
 me=await call("GET","/api/me",null,T); ok("customer sees admin updates",me.j.orders.find(o=>o.ref===o2.j.order.ref).status==="Delivered"&&me.j.tickets[0].status==="In Progress"&&me.j.tickets[0].stage===2);
 ok("customer token cannot use admin",(await call("PATCH","/api/admin/orders/"+o2.j.order.ref,{status:"Cancelled"},T)).s===401);
 console.log(`API tests: ${pass} passed, ${fail} failed`);
 return fail;
};
