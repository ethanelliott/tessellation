whenever sqlerror exit failure
alter system set processes = 1000 scope = spfile;
alter system set shared_pool_size = 800M scope = spfile;
shutdown immediate
startup
alter system register;
exit
